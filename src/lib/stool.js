/* 便便 × 飲食關聯分析：看「便便異常」跟「當天或前一天吃了什麼」有沒有關係。
 *
 * 純函式、不碰 UI 也不碰儲存，方便單獨測試。
 * 只做統計呈現，不下結論、不影響任何遊戲數值（醫療不扣血原則）。
 * 日期一律用執行環境的本地時區切日。
 */

/* ---------- 便便等級 ---------- */

/** 便便狀態轉等級：2＝拉肚子、1＝偏軟/有血、0＝正常（含空值）、null＝尿尿（不算排便）。 */
export function stoolLevel(val) {
  const s = String(val ?? "");
  if (/拉肚子|腹瀉|拉稀/.test(s)) return 2;
  if (/偏軟|軟便|有血|血便/.test(s)) return 1;
  if (/尿尿|小便/.test(s)) return null;
  return 0;
}

/* ---------- 食材拆解 ---------- */

/* 數字（含小數、分數 1/2）連同其後可能的單位，整段當分隔。
   單位在需求清單外多收：kg、小匙/大匙、份、號、碗（「瑞威 3 號海洋魚貝飼料」「炒蛋一份」）。 */
const UNIT = "kg|ml|cc|cal|大卡|小匙|大匙|匙|g|克|顆|粒|片|包|塊|條|個|根|隻|口|盒|杯|份|號|碗";
const NUM_RE = new RegExp(`\\d+(?:\\.\\d+)?(?:\\/\\d+(?:\\.\\d+)?)?\\s*(?:${UNIT})?`, "gi");
/* 中文數量詞（「煎蛋一顆」「三顆藍莓」「半片吐司」）也當分隔；一定要跟著單位，
   避免把「一些」「分兩半」這類字拆壞。 */
const CN_NUM_RE = /(?:[一二兩三四五六七八九十]+|半|幾)\s*(?:小匙|大匙|匙|顆|粒|片|包|塊|條|個|根|隻|口|盒|杯|份|碗)/g;
/* 生重／熟重標記（全形半形括號混用都吃），換成分隔。 */
const MARK_RE = /[(（]\s*(?:生重|熟重|生|熟)\s*[)）]/g;
/* 一般分隔符；其餘括號也當分隔（「去膀邊玩（豬肉）」「青蛙半身（便便獎勵」）。 */
const SEP_RE = /[、,，;；/+＋*×\s()（）[\]【】]+/;
/* 段落前後要削掉的標點 */
const TRIM_RE = /^[\s\p{P}\p{S}]+|[\s\p{P}\p{S}]+$/gu;
const MAX_LEN = 12;

/** 同義食材對照（完全相等才替換，不做子字串比對）→ 合併成常用名稱。 */
export const FOOD_ALIAS = {
  飯: "白飯",
  黃瓜: "大黃瓜",
  雞胸: "雞胸肉",
  鴨柳: "鴨柳條",
  薏仁泥: "薏仁",
  雞珍: "雞胗",
};

/** 一餐的自由文字 → 正規化食材名陣列（套用 FOOD_ALIAS 後去重、保持出現順序）。 */
export function foodTokens(note) {
  if (!note) return [];
  const s = String(note)
    .normalize("NFKC") // 全形數字/標點轉半形，後面的規則少一半變體
    .replace(MARK_RE, "、")
    .replace(NUM_RE, "、")
    .replace(CN_NUM_RE, "、");
  const out = [];
  const seen = new Set();
  for (let seg of s.split(SEP_RE)) {
    seg = seg.replace(TRIM_RE, "");
    seg = seg.replace(/^(?:生重|熟重)/, "").replace(TRIM_RE, ""); // 沒括號的「生重豬肉」
    if (seg.startsWith("生") && [...seg].length - 1 >= 2) seg = seg.slice(1);
    if (!seg || !/[\p{L}]/u.test(seg)) continue; // 空、純標點、純數字
    const chars = [...seg];
    if (chars.length > MAX_LEN) seg = chars.slice(0, MAX_LEN).join("") + "…";
    if (Object.hasOwn(FOOD_ALIAS, seg)) seg = FOOD_ALIAS[seg];
    if (!seen.has(seg)) {
      seen.add(seg);
      out.push(seg);
    }
  }
  return out;
}

/* ---------- 日期 ---------- */

const pad = (n) => String(n).padStart(2, "0");
const fmtDay = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
/** 毫秒時間戳 → 本地日期鍵 YYYY-MM-DD */
const dayKey = (ts) => fmtDay(new Date(ts));
/** 本地日期鍵的前一天（用 Date 的日期運算，跨月、跨年、日光節約都安全） */
function prevDay(key) {
  const [y, m, d] = key.split("-").map(Number);
  return fmtDay(new Date(y, m - 1, d - 1));
}

const pick = (r) => ({ ts: r.ts, val: r.val ?? "", note: r.note ?? "" });
const byTs = (a, b) => a.ts - b.ts;

/* ---------- 主分析 ---------- */

/**
 * 分析便便異常與當天/前一天飲食的關聯。
 * rows：全部紀錄（呼叫端請多抓 fromTs 前一天，前一天的餐才算得到）。
 * 便便日＝[fromTs, toTs] 內有排便紀錄（不含尿尿）的日子，當天等級取最嚴重者。
 */
export function analyzeStoolFood(rows, { fromTs = -Infinity, toTs = Infinity, minDays = 5 } = {}) {
  const list = Array.isArray(rows) ? rows : [];
  const valid = (r) => r && Number.isFinite(r.ts);

  // 每天的餐與排便（整天、不受範圍限制，供前一天與日誌使用）
  const mealsByDay = new Map();
  const stoolsByDay = new Map();
  for (const r of list) {
    if (!valid(r)) continue;
    if (r.type === "meal") {
      const k = dayKey(r.ts);
      if (!mealsByDay.has(k)) mealsByDay.set(k, []);
      mealsByDay.get(k).push(r);
    } else if (r.type === "potty" && stoolLevel(r.val) !== null) {
      const k = dayKey(r.ts);
      if (!stoolsByDay.has(k)) stoolsByDay.set(k, []);
      stoolsByDay.get(k).push(r);
    }
  }

  // 範圍內的便便日與當天最嚴重等級
  const dayLevel = new Map();
  for (const r of list) {
    if (!valid(r) || r.type !== "potty" || r.ts < fromTs || r.ts > toTs) continue;
    const lv = stoolLevel(r.val);
    if (lv === null) continue;
    const k = dayKey(r.ts);
    dayLevel.set(k, Math.max(dayLevel.get(k) ?? 0, lv));
  }

  // 每天的食材集合（舊資料的餐若有 chips 也一併算進去，與複製/編輯時合併 chips 與 note 的做法一致）
  const tokenCache = new Map();
  const dayFoods = (k) => {
    if (!tokenCache.has(k)) {
      const set = new Set();
      for (const m of mealsByDay.get(k) || []) {
        const text = [...(m.chips || []), m.note].filter(Boolean).join("、");
        for (const t of foodTokens(text)) set.add(t);
      }
      tokenCache.set(k, set);
    }
    return tokenCache.get(k);
  };

  let stoolDays = 0, abnormalDays = 0, diarrheaDays = 0;
  const stat = new Map(); // name → {days, abnormal, diarrhea}
  for (const [k, lv] of dayLevel) {
    stoolDays++;
    if (lv >= 1) abnormalDays++;
    if (lv === 2) diarrheaDays++;
    const exposed = new Set([...dayFoods(k), ...dayFoods(prevDay(k))]);
    for (const name of exposed) {
      const s = stat.get(name) || { days: 0, abnormal: 0, diarrhea: 0 };
      s.days++;
      if (lv >= 1) s.abnormal++;
      if (lv === 2) s.diarrhea++;
      stat.set(name, s);
    }
  }
  const abnormalRate = stoolDays ? abnormalDays / stoolDays : 0;

  const foods = [];
  let rareFoods = 0;
  for (const [name, s] of stat) {
    if (s.days < minDays) { rareFoods++; continue; }
    const rate = s.abnormal / s.days;
    foods.push({ name, days: s.days, abnormal: s.abnormal, diarrhea: s.diarrhea, rate, delta: rate - abnormalRate });
  }
  foods.sort((a, b) => b.rate - a.rate || b.days - a.days || a.name.localeCompare(b.name, "zh-Hant"));

  const meals = (k) => ({ day: k, meals: (mealsByDay.get(k) || []).slice().sort(byTs).map(pick) });
  const diarrheaLog = [...dayLevel]
    .filter(([, lv]) => lv === 2)
    .map(([k]) => k)
    .sort((a, b) => (a < b ? 1 : a > b ? -1 : 0))
    .map((k) => ({
      day: k,
      stools: (stoolsByDay.get(k) || []).slice().sort(byTs).map(pick),
      prev: meals(prevDay(k)),
      same: meals(k),
    }));

  return { stoolDays, abnormalDays, diarrheaDays, abnormalRate, foods, rareFoods, diarrheaLog };
}
