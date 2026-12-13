import React, { useState, useEffect, useMemo, useRef } from "react";
import { storage } from "./lib/storage";
import { classifyVoice, draftFor } from "./lib/voice";
import { analyzeStoolFood } from "./lib/stool";

/* ============ 資料鍵 ============ */
const K = {
  prof: "jojo:profile",
  logs: "jojo:logs",
  med: "jojo:medical",
  me: "jojo:me",
};

/* ============ 像素狗 ============ */
const DOG_AWAKE = [
  "..##........##..",
  ".####......####.",
  ".######..######.",
  "..############..",
  ".##############.",
  ".##############.",
  ".###.######.###.",
  ".##############.",
  ".######..######.",
  "..####....####..",
  "..############..",
  "...##########...",
  "..############..",
  ".####......####.",
  ".###........###.",
  "..##........##..",
];
function Pixels({ grid, label }) {
  const cell = 7;
  const rects = [];
  grid.forEach((row, y) =>
    row.split("").forEach((c, x) => {
      if (c === "#")
        rects.push(
          <rect key={`${x}-${y}`} x={x * cell} y={y * cell} width={cell} height={cell} />
        );
    })
  );
  return (
    <svg viewBox={`0 0 ${16 * cell} ${16 * cell}`} className="dog" aria-label={label}>
      <g fill="var(--ink)">{rects}</g>
    </svg>
  );
}

/* ============ 快速記錄設定（依設計 handoff） ============ */
const QUICK_CFG = {
  meal: { icon: "🍚", label: "吃飯", segName: "餐別", seg: ["早餐", "晚餐", "點心"], chipsName: "內容", chips: ["雞肉", "豬肉", "鹿肉", "鴨肉"], chipsToNote: true },
  // 活動：種類存在 chips[0]（沿用既有 chips 欄位，歸檔與匯出都吃得到），時長存 val（分鐘）
  walk: { icon: "🚶", label: "活動", segName: "種類", seg: ["散步", "室內玩", "出去玩"],
    customSeg: { inputType: "text", placeholder: "其他活動，例如 游泳" },
    seg2Name: "時長", seg2: ["15 分鐘", "30 分鐘", "45 分鐘", "60 分鐘"],
    customSeg2: { inputType: "number", placeholder: "分鐘數，例如 20" } },
  potty: { icon: "💩", label: "便便", segName: "狀態", seg: ["正常", "偏軟", "偏硬", "拉肚子"] },
  care: { icon: "🧼", label: "照顧", chipsName: "項目", chips: ["洗澡", "梳毛", "剪指甲", "清耳朵", "刷牙"] },
  health: { icon: "🩺", label: "健康", segName: "類型", seg: ["餵藥", "營養品", "看診"] },
  // 每日狀態：只用於長壓編輯（hidden＝不出現在底部快速記錄列），新增入口在健康分頁
  cond: { icon: "🩺", label: "狀態", segName: "狀況", seg: ["正常", "皮膚搔癢", "食慾不振", "精神不佳", "嘔吐", "咳嗽"],
    customSeg: { inputType: "text", placeholder: "其他狀況，例如 走路跛腳" }, hidden: true },
};

/** 紀錄類別 → 編輯時開哪個快速記錄面板（今天列表與月曆共用，兩邊編輯選項才一致） */
const SHEET_TYPE = { meal: "meal", walk: "walk", potty: "potty", care: "care", med: "health", supp: "health", cond: "cond" };

/** 列表上可編輯的類別：有快速面板的，加上看診（開就診表單） */
const canEdit = (type) => !!SHEET_TYPE[type] || type === "visit";

/* 看診：資料仍存在健康頁的就診紀錄（medical.visits），列表與月曆顯示時才轉成一列。
   舊資料與健康頁新增的只有日期沒有時間點 → 標成「全天」，排在當天最上面。 */
const VISIT_PREFIX = "visit:";
function visitToRow(v) {
  const allDay = !v.ts;
  return {
    id: VISIT_PREFIX + v.id, visitId: v.id, type: "visit", allDay,
    ts: v.ts || new Date(`${v.date}T23:59:59`).getTime(),
    by: v.by || "",
    val: v.reason && v.reason !== "看診" ? v.reason : "",
    chips: [],
    note: [v.clinic, v.med && `用藥：${v.med}`].filter(Boolean).join("・"),
  };
}
/** 看診改日期時，時間點跟著搬到新日期（時分不變） */
const moveTsToDate = (ts, date) => {
  if (!ts || dayKey(ts) === date) return ts;
  const d = new Date(ts);
  const [y, m, dd] = date.split("-").map(Number);
  d.setFullYear(y, m - 1, dd);
  return d.getTime();
};

/** 可一鍵複製的類別（列表與月曆共用判斷） */
const COPYABLE = ["meal", "med"];

/** 依現在時刻推餐別（快速記錄與一鍵複製共用） */
const mealByHour = () => {
  const h = new Date().getHours();
  return h >= 8 && h < 11 ? "早餐" : h >= 17 && h < 20 ? "晚餐" : "點心";
};

/** 12 小時制時間標籤：「上午 09:50」 */
const fmtTime = (ts) => {
  const d = new Date(ts);
  const h = d.getHours();
  return `${h < 12 ? "上午" : "下午"} ${pad2(((h + 11) % 12) + 1)}:${pad2(d.getMinutes())}`;
};

/** 紀錄列標題／副行（今天列表與月曆共用） */
const recTitle = (r) =>
  r.type === "train" ? `訓練 ${SKILLS.find((s) => s.id === r.val)?.name || r.val}`
  : r.type === "walk" ? `${r.chips?.[0] || "散步"} ${r.val} 分鐘`
  : r.type === "med" ? `餵藥${r.val ? "" : ""}`
  : r.type === "supp" ? "營養品"
  : `${TYPE_META[r.type]?.label || r.type}${r.val ? ` ${r.val}` : ""}`;
const recSub = (r) =>
  // 活動的 chips[0] 是種類，已經顯示在標題，副行不重複
  [...(r.type === "walk" ? [] : r.chips || []),
    (r.type === "med" || r.type === "supp") && r.val ? r.val : null, r.note]
    .filter(Boolean).join("・");

/* ============ 頭像上傳（置中裁方形 → data URL） ============ */
function cropTo(img, size, mime, q) {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const ctx = c.getContext("2d");
  const s = Math.min(img.width, img.height);
  ctx.drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, size, size);
  return c.toDataURL(mime, q);
}
const imageToDataUrl = (img) => cropTo(img, 128, "image/jpeg", 0.85); // 畫面顯示用，約 5–10KB
const imageToIconUrl = (img) => cropTo(img, 192, "image/png");        // PWA/favicon/通知圖示用

/* ============ 到期通知（Web Push） ============ */
const b64ToU8 = (s) => {
  const pad = "=".repeat((4 - (s.length % 4)) % 4);
  const raw = atob((s + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
};

function PushSetup({ flash }) {
  const [state, setState] = useState("checking"); // checking/unsupported/denied/off/on
  const [busy, setBusy] = useState(false);

  const refresh = async () => {
    if (!("serviceWorker" in navigator) || !("PushManager" in window) || !window.isSecureContext)
      return setState("unsupported");
    if (Notification.permission === "denied") return setState("denied");
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      const sub = reg && (await reg.pushManager.getSubscription());
      setState(sub ? "on" : "off");
    } catch { setState("off"); }
  };
  useEffect(() => { refresh(); }, []);

  const enable = async () => {
    setBusy(true);
    try {
      const reg = (await navigator.serviceWorker.getRegistration()) || (await navigator.serviceWorker.register("/sw.js"));
      await navigator.serviceWorker.ready;
      const { key } = await (await fetch("/api/push/key")).json();
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToU8(key) });
      await fetch("/api/push/subscribe", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(sub),
      });
      setState("on"); flash("🔔 到期通知已開啟");
    } catch {
      flash(Notification.permission === "denied" ? "通知權限被拒絕了" : "開啟失敗，請稍後再試");
      refresh();
    }
    setBusy(false);
  };

  const disable = async () => {
    setBusy(true);
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      const sub = reg && (await reg.pushManager.getSubscription());
      if (sub) {
        await fetch("/api/push/unsubscribe", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ endpoint: sub.endpoint }),
        });
        await sub.unsubscribe();
      }
      setState("off"); flash("🔕 已關閉通知");
    } catch { refresh(); }
    setBusy(false);
  };

  return (
    <div className="inlineForm">
      {(state === "unsupported" || state === "denied") && (
        <p className="formHint">
          {state === "unsupported" && "此環境不支援：請用 https 網址開啟；iPhone 需 iOS 16.4+ 並先「加入主畫面」。"}
          {state === "denied" && "你先前拒絕了通知權限，要到瀏覽器設定裡重新允許。"}
        </p>
      )}
      {state === "off" && <button className="primary" disabled={busy} onClick={enable}>🔔 開啟到期通知</button>}
      {state === "on" && (
        <>
          <button className="primary" disabled={busy} onClick={async () => {
            try {
              const reg = await navigator.serviceWorker.getRegistration();
              const sub = reg && (await reg.pushManager.getSubscription());
              if (!sub) { flash("此裝置尚未訂閱，請重新開啟通知"); setState("off"); return; }
              const res = await fetch("/api/push/test", {
                method: "POST", headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ endpoint: sub.endpoint }),
              });
              const r = await res.json();
              if (res.ok && r.sent > 0) flash("已發送測試通知到本裝置");
              else if (r.error === "not subscribed") { flash("伺服器沒有這台裝置的訂閱，請關閉後重新開啟通知"); setState("off"); }
              else flash("測試發送失敗，請關閉後重新開啟通知");
            } catch { flash("測試發送失敗，請稍後再試"); }
          }}>發送測試通知（本裝置）</button>
          <button className="ghost" disabled={busy} onClick={disable}>關閉本裝置的通知</button>
        </>
      )}
    </div>
  );
}

function MeQuickEdit({ me, onSave }) {
  const [v, setV] = useState(me || "");
  const dirty = v.trim() && v.trim() !== me;
  return (
    <div className="inlineForm">
      <label className="lab">我的名字
        <input className="input" value={v} maxLength={8} onChange={(e) => setV(e.target.value)} />
      </label>
      {dirty && <button className="primary" onClick={() => onSave(v.trim())}>儲存名字</button>}
    </div>
  );
}

function ProfileQuickEdit({ prof, onSave }) {
  const [birth, setBirth] = useState(prof?.birth || "");
  const [goalKg, setGoalKg] = useState(prof?.goalKg ?? "");
  const dirty = birth !== (prof?.birth || "") || String(goalKg) !== String(prof?.goalKg ?? "");
  return (
    <div className="inlineForm">
      <label className="lab">生日
        <input className="input" type="date" value={birth} onChange={(e) => setBirth(e.target.value)} />
      </label>
      <label className="lab">目標體重（公斤）
        <input className="input" type="number" step="0.1" value={goalKg} onChange={(e) => setGoalKg(e.target.value)} />
      </label>
      {dirty && (
        <button className="primary" onClick={() => onSave({ birth, goalKg: Number(goalKg) || null })}>
          儲存基本資料
        </button>
      )}
    </div>
  );
}

function AvatarForm({ prof, onSave }) {
  const [picked, setPicked] = useState(null); // { avatar, avatarIcon }

  const onFile = async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    try {
      const img = await createImageBitmap(f);
      setPicked({ avatar: imageToDataUrl(img), avatarIcon: imageToIconUrl(img) });
    } catch { setPicked(null); }
  };

  return (
    <div className="inlineForm">
      <input className="input" type="file" accept="image/*" onChange={onFile} />
      {picked && (
        <>
          <div className="avatarPrev"><img className="dogPhoto" src={picked.avatar} alt="頭像預覽" /></div>
          <button className="primary" onClick={() => onSave(picked)}>就用這張</button>
        </>
      )}
      {prof?.avatar && (
        <button className="ghost" onClick={() => onSave(null)}>恢復預設像素狗</button>
      )}
    </div>
  );
}

/* ============ 技能樹 ============ */
const SKILLS = [
  { id: "sit", name: "坐下", tier: "基礎" },
  { id: "down", name: "趴下", tier: "基礎" },
  { id: "stay", name: "等待", tier: "基礎" },
  { id: "come", name: "召回", tier: "基礎" },
  { id: "leash", name: "牽繩不暴衝", tier: "基礎" },
  { id: "potty", name: "定點上廁所", tier: "基礎" },
  { id: "paw", name: "握手", tier: "進階" },
  { id: "roll", name: "翻滾", tier: "進階" },
  { id: "dead", name: "裝死", tier: "進階" },
  { id: "weave", name: "繞腿", tier: "進階" },
  { id: "fetch", name: "尋回", tier: "進階" },
  { id: "quiet", name: "安靜指令", tier: "進階" },
];
const TIERS = [
  { at: 0, label: "未開始" },
  { at: 10, label: "學習中" },
  { at: 25, label: "熟練" },
  { at: 50, label: "精通" },
];
const skillLevel = (reps) => {
  let l = 0;
  TIERS.forEach((t, i) => { if (reps >= t.at) l = i; });
  return l;
};

/* ============ 工具 ============ */
const uid = () => Math.random().toString(36).slice(2, 9);
const pad2 = (n) => String(n).padStart(2, "0");
/** ts → datetime-local 欄位值（本地時區） */
const tsToLocalInput = (ts) => {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
};
/** 生日 → 「X 歲 Y 個月」（未滿一歲只顯示月）。無效或未設回傳 null。 */
function ageText(birth) {
  if (!birth) return null;
  const b = new Date(birth), now = new Date();
  let months = (now.getFullYear() - b.getFullYear()) * 12 + (now.getMonth() - b.getMonth());
  if (now.getDate() < b.getDate()) months--;
  if (!Number.isFinite(months) || months < 0) return null;
  const y = Math.floor(months / 12), m = months % 12;
  return y > 0 ? `${y} 歲${m ? ` ${m} 個月` : ""}` : `${m} 個月`;
}
const dayKey = (d) => new Date(d).toLocaleDateString("sv-SE");
const today = () => dayKey(Date.now());
const daysBetween = (a, b) => Math.round((new Date(b) - new Date(a)) / 86400000);
const clamp = (n, a, b) => Math.max(a, Math.min(b, n));

const TYPE_META = {
  meal: { label: "吃飯", icon: "🍚" },
  walk: { label: "活動", icon: "🚶" },
  potty: { label: "便便", icon: "💩" },
  train: { label: "訓練", icon: "🎓" },
  care: { label: "照顧", icon: "🧼" },
  med: { label: "餵藥", icon: "💊" },
  supp: { label: "營養品", icon: "🌿" },
  cond: { label: "狀態", icon: "🩺" },
  weight: { label: "體重", icon: "⚖️" },
  visit: { label: "看診", icon: "🏥" }, // 資料存在 medical.visits，列表與月曆顯示時才轉成列
};

/* ============ 主元件 ============ */
export default function JojoLog() {
  const [ready, setReady] = useState(false);
  const [me, setMe] = useState(null);
  const [prof, setProf] = useState(null);
  const [logs, setLogs] = useState([]);
  const [med, setMed] = useState({ vax: [], visits: [], weights: [], temps: [] });
  const [tab, setTab] = useState("today");
  const [sheet, setSheet] = useState(null);      // "settings" ＝ JOJO 設定面板
  const [quick, setQuick] = useState(null);      // 快速記錄 bottom sheet：{type, seg, chips, note, at, editId}
  const [menuId, setMenuId] = useState(null);    // 長壓選單指向的紀錄 id
  const [confirmDel, setConfirmDel] = useState(false); // 刪除需要點兩次確認
  useEffect(() => { setConfirmDel(false); }, [menuId]);
  const [toast, setToast] = useState("");
  const [toastAct, setToastAct] = useState(null); // toast 上的補救按鈕，如語音記錄後的「改分類」
  const [voiceOn, setVoiceOn] = useState(false);  // 語音記錄面板
  const [visitEdit, setVisitEdit] = useState(null); // 從列表或月曆編輯的看診（就診紀錄）
  const [recat, setRecat] = useState(null);       // 要改分類的紀錄 id
  const [wx, setWx] = useState(null);

  /* 板橋天氣：載入時抓一次，之後每 30 分鐘更新（伺服器端另有快取） */
  useEffect(() => {
    let stop = false;
    const load = async () => { const w = await storage.weather(); if (!stop && w) setWx(w); };
    load();
    const t = setInterval(load, 30 * 60 * 1000);
    return () => { stop = true; clearInterval(t); };
  }, []);

  /* 載入 */
  useEffect(() => {
    (async () => {
      const read = async (key, shared, fallback) => {
        try {
          const r = await storage.get(key, shared);
          return r ? JSON.parse(r.value) : fallback;
        } catch { return fallback; }
      };
      setMe(await read(K.me, false, null));
      setProf(await read(K.prof, true, null));
      setLogs(await read(K.logs, true, []));
      setMed(await read(K.med, true, { vax: [], visits: [], weights: [], temps: [] }));
      setReady(true);
    })();
  }, []);

  /* 輪詢：每 20 秒（與切回前景時）拉共用資料，家人剛記的紀錄才看得到 */
  useEffect(() => {
    if (!ready) return;
    let stop = false;
    const refresh = async () => {
      try {
        const [p, l, m] = await Promise.all([
          storage.get(K.prof, true),
          storage.get(K.logs, true),
          storage.get(K.med, true),
        ]);
        if (stop) return;
        if (p) setProf(JSON.parse(p.value));
        if (l) setLogs(JSON.parse(l.value));
        if (m) setMed(JSON.parse(m.value));
      } catch { /* 離線或伺服器沒開：維持現狀，下次再試 */ }
    };
    const t = setInterval(refresh, 20000);
    const onVis = () => { if (document.visibilityState === "visible") refresh(); };
    document.addEventListener("visibilitychange", onVis);
    return () => { stop = true; clearInterval(t); document.removeEventListener("visibilitychange", onVis); };
  }, [ready]);

  /** 提示訊息；帶 act 時會多一顆補救按鈕，並延長停留時間讓人來得及點 */
  const flashRef = useRef(null);
  const flash = (m, act = null) => {
    clearTimeout(flashRef.current);
    setToast(m); setToastAct(act);
    flashRef.current = setTimeout(() => { setToast(""); setToastAct(null); }, act ? 5000 : 1600);
  };

  const setterFor = { [K.prof]: setProf, [K.logs]: setLogs, [K.med]: setMed };
  /** 寫入共用資料。成功回 true；失敗時把本機狀態還原成 prev（否則 20 秒後輪詢
   *  會用伺服器的舊資料蓋掉畫面，那筆就無聲消失），並回 false 讓呼叫端保留輸入。 */
  const save = async (key, val, shared, prev) => {
    try {
      const sent = JSON.stringify(val);
      const r = await storage.set(key, sent, shared);
      // 寫入時撞到別人的更新 → storage 層已合併，畫面同步成合併後的結果
      if (shared && r && r.value !== sent) setterFor[key]?.(JSON.parse(r.value));
      return true;
    } catch {
      if (prev !== undefined) setterFor[key]?.(prev);
      flash("存檔失敗，請再試一次");
      return false;
    }
  };

  const addLog = async (entry, toastMsg) => {
    const { ts, ...rest } = entry;
    let t = ts || Date.now();
    if (!ts) {
      // 距最新群組「錨點」（該組第一筆）3 分鐘內的新紀錄：時間直接貼齊錨點那一分鐘，
      // 自動歸入同一時間群組；組內用毫秒差維持順序，顯示上完全同一時間。
      const tk = dayKey(Date.now());
      const todays = logs.filter((l) => dayKey(l.ts) === tk); // logs 已依 ts 新到舊
      if (todays.length) {
        let ai = 0;
        while (ai + 1 < todays.length && todays[ai].ts - todays[ai + 1].ts <= GROUP_GAP_MS) ai++;
        const anchor = todays[ai].ts;
        if (Date.now() - anchor <= GROUP_GAP_MS) {
          const floor = Math.floor(anchor / 60000) * 60000;
          t = Math.min(floor + 59999, todays[0].ts + 1); // 錨點的分鐘內，排在組內最上面
        }
      }
    }
    const e = { id: uid(), ts: t, by: me || "?", ...rest };
    // 補記過去時間的紀錄也要落在正確位置，統一依時間新到舊排
    const next = [e, ...logs].sort((a, b) => b.ts - a.ts).slice(0, 800);
    setLogs(next);
    // 存不進去就不關面板，輸入都還在，再按一次儲存即可
    if (!(await save(K.logs, next, true, logs))) { flash("尚未同步，請再按一次儲存"); return null; }
    setSheet(null); setQuick(null);
    flash(toastMsg || `已記錄 ${TYPE_META[entry.type]?.icon || ""} ✓`);
    return e;
  };

  const deleteLog = async (id) => {
    if (String(id).startsWith(VISIT_PREFIX)) {
      const vid = id.slice(VISIT_PREFIX.length);
      if (!(await saveMed({ ...med, visits: (med.visits || []).filter((v) => v.id !== vid) }))) return;
      setMenuId(null);
      flash("已刪除");
      return;
    }
    const n = logs.filter((l) => l.id !== id);
    setLogs(n);
    if (!(await save(K.logs, n, true, logs))) return;
    setMenuId(null);
    flash("已刪除");
  };

  /* 快速記錄面板：儲存（新增或更新） */
  const saveQuick = async (q, v) => {
    const ts = v.at ? new Date(v.at).getTime() : undefined;
    if (q.editId) {
      const orig = logs.find((l) => l.id === q.editId);
      if (!orig) { setQuick(null); return; }
      const patch = { note: v.note, chips: q.type === "meal" ? [] : v.chips, ts: ts ?? orig.ts };
      if (q.type === "meal") patch.val = v.seg || orig.val;
      else if (q.type === "walk") {
        patch.val = parseInt(v.seg2) || orig.val;
        patch.chips = v.seg ? [v.seg] : orig.chips || [];
      }
      else if (q.type === "potty") patch.val = v.seg || orig.val;
      else if (q.type === "care") patch.val = "";
      else if (q.type === "cond") patch.val = v.seg || orig.val;
      else if (q.type === "health") { patch.val = ""; patch.type = v.seg === "營養品" ? "supp" : "med"; }
      const next = logs.map((l) => (l.id === q.editId ? { ...l, ...patch } : l)).sort((a, b) => b.ts - a.ts);
      setLogs(next);
      if (!(await save(K.logs, next, true, logs))) return; // 面板留著，可重試
      setQuick(null); flash("已更新 ✓");
      return;
    }
    if (q.type === "health" && v.seg === "看診") {
      // 補記也要記到選的那天（以前一律記成今天）；同時存時間點，今天列表才排得進去
      const vts = ts ?? Date.now();
      const visit = { id: uid(), date: dayKey(vts), ts: vts, by: me || "?", clinic: "", reason: v.note || "看診", med: "" };
      if (!(await saveMed({ ...med, visits: [visit, ...(med.visits || [])] }))) return;
      setQuick(null); flash("已記錄 🏥 看診 ✓");
      return;
    }
    if (q.type === "meal") await addLog({ type: "meal", val: v.seg || mealByHour(), chips: [], note: v.note, ts });
    else if (q.type === "walk") await addLog({ type: "walk", val: parseInt(v.seg2) || 30, chips: [v.seg || "散步"], note: v.note, ts });
    else if (q.type === "potty") await addLog({ type: "potty", val: v.seg || "正常", note: v.note, ts });
    else if (q.type === "care") await addLog({ type: "care", val: "", chips: v.chips, note: v.note, ts });
    else if (q.type === "health") await addLog({ type: v.seg === "營養品" ? "supp" : "med", val: "", chips: [], note: v.note, ts });
  };

  /* 一鍵複製：以現在時間新增一筆相同內容。吃飯的餐別依時刻自動判斷；餵藥照抄藥名劑量 */
  const copyLog = (r) => {
    if (r.type === "meal")
      return addLog({ type: "meal", val: mealByHour(), chips: [], note: [...(r.chips || []), r.note].filter(Boolean).join("、") }, "已複製 🍚 ✓");
    if (r.type === "med")
      return addLog({ type: "med", val: r.val || "", chips: [...(r.chips || [])], note: r.note || "" }, "已複製 💊 ✓");
  };

  /* 語音記錄：確認過的文字 → 判類別 → 直接記一筆。
     判不出類別（或判錯要改）時，交給分類選單處理，原句一律留在備註不會遺失。 */
  const recordVoice = async (text) => {
    const d = classifyVoice(text);
    if (!d) { setVoiceOn(false); setRecat({ text }); return; }
    const rec = await addLog({ type: d.type, val: d.val, chips: d.chips, note: d.note });
    if (!rec) return; // 存檔失敗：語音面板留著，文字還在
    setVoiceOn(false);
    flash(`已記錄 ${recTitle(d)}`, { label: "改分類", run: () => setRecat({ id: rec.id, text }) });
  };

  /** 語音記錄選（或改）分類：新的就記一筆，既有的就換類別，備註與時間都保留 */
  const applyCategory = async (type) => {
    const text = recat?.text || "";
    if (recat?.id) {
      const orig = logs.find((l) => l.id === recat.id);
      setRecat(null);
      if (!orig) return;
      const d = draftFor(type, text);
      await editLog(orig.id, { type: d.type, val: d.val, chips: d.chips });
      flash(`已改成 ${TYPE_META[type]?.icon || ""} ${TYPE_META[type]?.label || type}`);
    } else {
      const d = draftFor(type, text);
      if (await addLog({ type: d.type, val: d.val, chips: d.chips, note: text })) setRecat(null);
    }
  };

  /* 長壓選單 → 編輯：把該筆帶回對應面板 */
  const startEdit = (r) => {
    if (r.type === "visit") {
      setMenuId(null);
      setVisitEdit((med.visits || []).find((v) => v.id === r.visitId) || null);
      return;
    }
    const qt = SHEET_TYPE[r.type];
    if (!qt) return;
    setMenuId(null);
    setQuick({
      type: qt, editId: r.id,
      seg: r.type === "walk" ? r.chips?.[0] || "散步"
        : r.type === "med" ? "餵藥" : r.type === "supp" ? "營養品"
        : r.val || null,
      seg2: r.type === "walk" ? `${r.val} 分鐘` : null,
      chips: r.chips ? [...r.chips]
        : qt === "care" && r.val && QUICK_CFG.care.chips.includes(r.val) ? [r.val] : [],
      note: (r.type === "med" || r.type === "supp") && r.val
        ? [r.val, r.note].filter(Boolean).join("・")
        : qt === "care" && r.val && !QUICK_CFG.care.chips.includes(r.val)
          ? [r.val, r.note].filter(Boolean).join("・")
          : qt === "meal" && r.chips && r.chips.length
            ? [...r.chips, r.note].filter(Boolean).join("、")
            : r.note || "",
      at: tsToLocalInput(r.ts),
    });
  };

  /* 事後編輯日誌（內容/備註/時間），改完依時間重排 */
  const editLog = async (id, patch) => {
    const next = logs.map((l) => (l.id === id ? { ...l, ...patch } : l)).sort((a, b) => b.ts - a.ts);
    setLogs(next);
    if (await save(K.logs, next, true, logs)) flash("✏️ 修改好了");
  };

  /* 拖拉排序同一時刻（分鐘）內的紀錄：直接互換原有的 ts，不用逐筆調整時間 */
  const reorderLogs = async (assignments) => {
    const tsById = new Map(assignments.map((a) => [a.id, a.ts]));
    const next = logs.map((l) => (tsById.has(l.id) ? { ...l, ts: tsById.get(l.id) } : l)).sort((a, b) => b.ts - a.ts);
    setLogs(next); await save(K.logs, next, true, logs);
  };

  const saveMed = async (next) => { setMed(next); return save(K.med, next, true, med); };
  const saveProf = async (next) => { setProf(next); return save(K.prof, next, true, prof); };


  /* 屬性計算 —— 全部來自真實紀錄 */
  const stats = useMemo(() => {
    const now = Date.now();
    const within = (d) => logs.filter((l) => now - l.ts < d * 86400000);

    const walk7 = within(7).filter((l) => l.type === "walk")
      .reduce((s, l) => s + (Number(l.val) || 0), 0);
    const vitality = clamp(Math.round((walk7 / (7 * 60)) * 100), 0, 100);

    const reps = prof?.skills || {};
    const skillTotal = SKILLS.reduce((s, k) => s + Math.min(reps[k.id] || 0, 50), 0);
    const skill = Math.round((skillTotal / (SKILLS.length * 50)) * 100);

    const days = new Set(within(30).map((l) => dayKey(l.ts)));
    const bond = clamp(Math.round((days.size / 30) * 100), 0, 100);

    const w = med.weights?.slice().sort((a, b) => a.date.localeCompare(b.date));
    const latest = w?.length ? w[w.length - 1].kg : null;
    let body = null;
    if (latest && prof?.goalKg) {
      const off = Math.abs(latest - prof.goalKg) / prof.goalKg;
      body = clamp(Math.round(100 - off * 320), 15, 100);
    }
    return { vitality, skill, bond, body, walk7, latest };
  }, [logs, prof, med]);

  const streak = useMemo(() => {
    const set = new Set(logs.map((l) => dayKey(l.ts)));
    let n = 0;
    for (let i = 0; i < 400; i++) {
      const d = dayKey(Date.now() - i * 86400000);
      if (set.has(d)) n++;
      else if (i > 0) break;
    }
    return n;
  }, [logs]);

  // 看診存在 medical.visits，顯示時併進來（今天列表、選單、月曆共用）
  const visitRows = useMemo(() => (med.visits || []).map(visitToRow), [med]);
  const allRows = useMemo(() => [...logs, ...visitRows].sort((a, b) => b.ts - a.ts), [logs, visitRows]);
  const todayLogs = allRows.filter((l) => dayKey(l.ts) === today());
  // 心情：依今天的活動次數（散步／室內玩／出去玩都算）。兩次以上＝好、一次＝普通、還沒動＝差
  const walksToday = todayLogs.filter((l) => l.type === "walk").length;
  const moodText = walksToday >= 2 ? "😊 好" : walksToday >= 1 ? "🙂 普通" : "😞 差";
  const age = prof?.birth ? daysBetween(prof.birth, Date.now()) : null;
  const menuRec = menuId ? allRows.find((l) => l.id === menuId) : null;

  if (!ready) return <Shell><div className="loading">載入中…</div></Shell>;
  if (!me) return <Shell><NameSetup onDone={(n) => { setMe(n); save(K.me, n, false); }} /></Shell>;
  if (!prof) return <Shell><ProfileSetup onDone={saveProf} /></Shell>;

  return (
    <Shell>
      {/* 頭部列 */}
      <header className="top">
        <button className="avatarBtn" title="JOJO 設定" onClick={() => setSheet("avatar")}>
          {typeof prof.avatar === "string"
            ? <img className="avatarImg" src={prof.avatar} alt="JOJO" />
            : <span className="avatarFallback"><Pixels grid={DOG_AWAKE} label="JOJO" /></span>}
        </button>
        <div className="who">
          <div className="petName">{prof.name || "JOJO"}</div>
          <div className="petAge">{ageText(prof.birth) || "尚未設定生日"}</div>
        </div>
        <div className="pills">
          {age !== null && <span className="pill day">DAY {age}</span>}
          <span className="pill streak">🔥 連續 {streak}</span>
        </div>
      </header>

      {/* 狀態卡 */}
      <section className="statusCard">
        <div className="essentials">
          <div><span className="esLabel">心情</span><span className="esVal">{moodText}</span></div>
          <div><span className="esLabel">體重</span><span className="esVal">{stats.latest ? `${stats.latest} kg` : "—"}</span></div>
          <div><span className="esLabel">今日筆數</span><span className="esVal">{todayLogs.length} 筆</span></div>
        </div>
        {wx && (
          <div className={wx.temp >= 32 ? "wxLine hot" : "wxLine"}>
            <span>📍</span> 板橋 {wx.temp}°C・濕度 {wx.humidity}%
          </div>
        )}
      </section>

      {/* 分頁列 */}
      <div className="tabRow">
        <span className="tabName">
          {{ today: "今天", health: "健康", cal: "月曆" }[tab]}
          {tab === "today" && <span className="tabCount"> {todayLogs.length}</span>}
        </span>
        <div className="tabPills">
          {[["today", "今天"], ["health", "健康"], ["cal", "月曆"]].map(([k, l]) => (
            <button key={k} className={tab === k ? "tabPill on" : "tabPill"} onClick={() => setTab(k)}>{l}</button>
          ))}
        </div>
      </div>

      <main className="content">
        {tab === "today" && <TodayGroups logs={todayLogs} onMenu={setMenuId} onCopy={copyLog} onReorder={reorderLogs} />}
        {tab === "health" && <HealthView med={med} prof={prof} logs={logs} onSave={saveMed} onAddLog={addLog} />}
        {tab === "cal" && <CalendarView logs={logs} extra={visitRows} onEdit={editLog} onOpenEdit={startEdit}
          onCopy={copyLog} onDelete={deleteLog} />}
      </main>

      {/* 底部快速記錄列（語音鈕浮在上方，不動原本五顆按鈕） */}
      <div className="actionBarWrap">
        <button className="micFab" title="語音記錄" onClick={() => setVoiceOn(true)}><Ico name="mic" size={22} /></button>
        <div className="actionBar">
          {Object.entries(QUICK_CFG).filter(([, c]) => !c.hidden).map(([k, c]) => (
            <button key={k} className="actionBtn"
              onClick={() => setQuick({ type: k, seg: null, chips: [], note: "", at: "", editId: null })}>
              <span className="aIcon">{c.icon}</span>
              <span className="aLabel">{c.label}</span>
            </button>
          ))}
        </div>
      </div>

      {/* 長壓選單 */}
      {menuRec && (
        <div className="menuBack" onClick={() => setMenuId(null)}>
          <div className="menuCard" onClick={(e) => e.stopPropagation()}>
            <div className="menuHead">
              <span className="menuIcon">{TYPE_META[menuRec.type]?.icon}</span>
              <span className="menuTitle">{recTitle(menuRec)}</span>
            </div>
            <div className="menuActs">
              {canEdit(menuRec.type) && (
                <button className="menuEdit" onClick={() => startEdit(menuRec)}><Ico name="edit" size={16} />編輯</button>
              )}
              <button className={confirmDel ? "menuDel confirm" : "menuDel"}
                onClick={() => (confirmDel ? deleteLog(menuRec.id) : setConfirmDel(true))}>
                {confirmDel ? "確定刪除？再點一次" : <><Ico name="trash" size={16} />刪除</>}
              </button>
              <button className="menuCancel" onClick={() => setMenuId(null)}>取消</button>
            </div>
          </div>
        </div>
      )}

      {/* 快速記錄面板 */}
      {quick && (
        <QuickSheet key={quick.editId || quick.type} q={quick}
          extraChips={prof?.customChips?.[quick.type] || []}
          onAddChip={(c) => {
            const cur = prof?.customChips || {};
            saveProf({ ...prof, customChips: { ...cur, [quick.type]: [...(cur[quick.type] || []), c] } });
          }}
          onDelChip={(c) => {
            const cur = prof?.customChips || {};
            const next = (cur[quick.type] || []).filter((x) => x !== c);
            saveProf({ ...prof, customChips: { ...cur, [quick.type]: next } });
            flash(`已移除「${c}」`);
          }}
          onSave={(v) => saveQuick(quick, v)}
          onClose={() => setQuick(null)} />
      )}

      {/* 語音記錄 */}
      {voiceOn && <VoiceSheet onSubmit={recordVoice} onClose={() => setVoiceOn(false)} />}

      {/* 選／改分類（語音判不出類別，或記完想改） */}
      {recat && (
        <div className="menuBack" onClick={() => setRecat(null)}>
          <div className="menuCard" onClick={(e) => e.stopPropagation()}>
            <div className="menuHead">
              <span className="menuIcon">🎤</span>
              <span className="menuTitle">{recat.id ? "改成哪一類？" : "這句要記成哪一類？"}</span>
            </div>
            {recat.text && <p className="voiceQuote">「{recat.text}」</p>}
            <div className="catGrid">
              {[["meal", "🍚", "吃飯"], ["walk", "🚶", "活動"], ["potty", "💩", "便便"],
                ["care", "🧼", "照顧"], ["med", "💊", "餵藥"], ["supp", "🌿", "營養品"],
                ["cond", "🩺", "狀態"]].map(([t, icon, label]) => (
                <button key={t} className="catBtn" onClick={() => applyCategory(t)}>
                  <span className="aIcon">{icon}</span><span className="aLabel">{label}</span>
                </button>
              ))}
            </div>
            <button className="menuCancel" onClick={() => setRecat(null)}>取消</button>
          </div>
        </div>
      )}

      {visitEdit && (
        <Sheet title="編輯・看診" onClose={() => setVisitEdit(null)}>
          <VisitForm initial={visitEdit} onAdd={async (nv) => {
            const ok = await saveMed({ ...med, visits: (med.visits || []).map((x) => (x.id === nv.id ? nv : x)) });
            if (ok) { setVisitEdit(null); flash("已更新 ✓"); }
          }} />
        </Sheet>
      )}

      {sheet && (
        <Sheet onClose={() => setSheet(null)} title="JOJO 設定">
          {sheet === "avatar" && <>
            <MeQuickEdit me={me} onSave={async (n) => {
              setMe(n); await save(K.me, n, false);
              flash("✍️ 名字改好了");
            }} />
            <ProfileQuickEdit prof={prof} onSave={async (patch) => {
              await saveProf({ ...prof, ...patch });
              flash("📝 基本資料更新了");
            }} />
            <AvatarForm prof={prof} onSave={async (picked) => {
              await saveProf({ ...prof, avatar: picked?.avatar ?? null, avatarIcon: picked?.avatarIcon ?? null });
              setSheet(null); flash(picked ? "🐶 頭像換好了" : "🐶 回到預設狗");
            }} />
            <PushSetup flash={flash} />
            <div className="inlineForm">
              <button className="primary" onClick={async () => {
                flash("📤 匯出中…");
                try {
                  const r = await fetch("/api/export", { method: "POST" });
                  const d = await r.json();
                  if (r.ok && d.ok) flash(`📤 匯出完成，共 ${d.rows} 筆紀錄`);
                  else flash(d.error === "EXPORT_SHEET_URL not set" ? "尚未設定匯出網址（見 README）" : "匯出失敗，請稍後再試");
                } catch { flash("匯出失敗，請稍後再試"); }
              }}>📤 匯出到 Google 試算表</button>
            </div>
          </>}
        </Sheet>
      )}

      {toast && (
        <div className="toast">
          {toast}
          {toastAct && (
            <button className="toastAct"
              onClick={() => { const r = toastAct.run; setToast(""); setToastAct(null); r(); }}>
              {toastAct.label}
            </button>
          )}
        </div>
      )}
    </Shell>
  );
}

/* ============ 外殼與樣式 ============ */
function Shell({ children }) {
  return (
    <div className="root">
      <style>{CSS}</style>
      <div className="frame">{children}</div>
    </div>
  );
}

/* ============ 設定流程 ============ */
function NameSetup({ onDone }) {
  const [v, setV] = useState("");
  return (
    <div className="setup">
      <h1 className="setupTitle">你是誰？</h1>
      <input className="input" value={v} onChange={(e) => setV(e.target.value)} placeholder="例如：媽、阿哲" maxLength={8} />
      <button className="primary" disabled={!v.trim()} onClick={() => onDone(v.trim())}>開始</button>
    </div>
  );
}

function ProfileSetup({ onDone }) {
  const [f, setF] = useState({ name: "JOJO", birth: "", breed: "", goalKg: "" });
  return (
    <div className="setup">
      <h1 className="setupTitle">JOJO 的基本資料</h1>
      <label className="lab">名字<input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
      <label className="lab">生日<input className="input" type="date" value={f.birth} onChange={(e) => setF({ ...f, birth: e.target.value })} /></label>
      <label className="lab">品種<input className="input" value={f.breed} onChange={(e) => setF({ ...f, breed: e.target.value })} placeholder="米克斯" /></label>
      <label className="lab">目標體重（公斤）<input className="input" type="number" step="0.1" value={f.goalKg} onChange={(e) => setF({ ...f, goalKg: e.target.value })} placeholder="12.5" /></label>
      <button className="primary" onClick={() => onDone({ ...f, goalKg: Number(f.goalKg) || null, skills: {} })}>建立</button>
    </div>
  );
}

/* ============ 記錄表單 ============ */
function Row({ children }) { return <div className="row">{children}</div>; }

/** 記錄時間欄：留空＝現在。回傳給表單的是 datetime-local 字串。 */
function TimePick({ value, onChange }) {
  return (
    <label className="lab">時間
      <input className="input" type="datetime-local" value={value}
        onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}
const pickTs = (at) => (at ? new Date(at).getTime() : undefined);

const GROUP_GAP_MS = 3 * 60000; // 相鄰兩筆間隔 3 分鐘內都算同一群組，慢慢記錄不用趕時間

/* ============ 近 7 天摘要（就醫時給獸醫看的近況） ============ */
const tally = (arr) => {
  const m = new Map();
  arr.forEach((x) => m.set(x, (m.get(x) || 0) + 1));
  return [...m.entries()].sort((a, b) => b[1] - a[1]);
};
const fmtTally = (pairs) => pairs.map(([k, n]) => (n > 1 ? `${k}×${n}` : k)).join("、");
/** 食材名稱去掉尾端份量，讓「鴨肉50」「鴨肉70」歸成同一種食材 */
const foodName = (t) => {
  const base = t.replace(/\s*[\d.]+\s*(g|G|克|ml|ML|cc|CC|cal|大卡|匙|顆|粒|片|包|球)?$/, "").trim();
  return base && /[^\d.\s]/.test(base) ? base : t;
};
const md = (d) => { const x = new Date(d); return `${x.getMonth() + 1}/${x.getDate()}`; };
const POTTY_BAD = ["拉肚子", "腹瀉", "偏軟", "軟便", "偏硬", "便秘", "有血"];

/** 近 N 天的紀錄摘要。純計算，不動任何資料。 */
function weekSummary(logs, med, now = Date.now(), days = 7) {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - (days - 1));
  const from = start.getTime();
  const fromKey = dayKey(from);
  // 上界取今天結束：家人手機時鐘些微超前也不會漏掉剛記的那筆
  const endOfToday = new Date(now).setHours(23, 59, 59, 999);
  const inRange = (logs || []).filter((l) => l.ts >= from && l.ts <= endOfToday);
  const of = (t) => inRange.filter((l) => l.type === t);

  const meals = of("meal"), walks = of("walk"), pottys = of("potty");
  const meds = of("med"), supps = of("supp"), conds = of("cond"), cares = of("care");
  const walkMin = walks.reduce((n, l) => n + (Number(l.val) || 0), 0);
  const pottyBad = pottys.filter((l) => POTTY_BAD.some((k) => String(l.val || "").includes(k)));
  const foods = meals.flatMap((l) =>
    String(l.note || "").split("、").map((x) => foodName(x.trim())).filter(Boolean));

  const ws = (med.weights || []).slice().sort((a, b) => a.date.localeCompare(b.date));
  const temps = (med.temps || []).filter((t) => t.date >= fromKey).sort((a, b) => b.date.localeCompare(a.date));
  const visits = (med.visits || []).filter((v) => v.date >= fromKey);

  return {
    from, to: now, days,
    total: inRange.length,
    recordedDays: new Set(inRange.map((l) => dayKey(l.ts))).size,
    meals: meals.length, mealsPerDay: (meals.length / days).toFixed(1), foods: tally(foods),
    walks: walks.length, walkMin, walkMinPerDay: Math.round(walkMin / days),
    walkKinds: tally(walks.map((l) => l.chips?.[0] || "散步")),
    pottys: pottys.length, pottyBad: pottyBad.length, pottyDist: tally(pottys.map((l) => l.val || "正常")),
    meds: meds.length, medNames: tally(meds.map((l) => (l.note || l.val || "").trim()).filter(Boolean)),
    supps: supps.length, cares: cares.length,
    condDays: groupByDay(conds), condCount: conds.length,
    weight: ws[ws.length - 1] || null, prevWeight: ws.length > 1 ? ws[ws.length - 2] : null,
    temps, visits,
  };
}

/** 狀態紀錄依日期分組（舊→新，看得出變化）；同一天多筆併在同一行 */
function groupByDay(list) {
  const out = [];
  [...list].sort((a, b) => a.ts - b.ts).forEach((l) => {
    const day = md(l.ts);
    const text = [l.val, l.note].filter(Boolean).join("・");
    const last = out[out.length - 1];
    if (last && last.day === day) last.items.push(text);
    else out.push({ day, items: [text] });
  });
  return out;
}

/** 摘要轉成一段純文字，方便貼到 LINE 或給獸醫看 */
function summaryText(sum, name) {
  const L = [`${name || "JOJO"} 近 ${sum.days} 天摘要（${md(sum.from)}–${md(sum.to)}）`];
  // 看診最先問的是症狀與排泄，排在前面
  if (sum.condDays.length) {
    L.push("狀態：");
    sum.condDays.forEach((d) => L.push(`  ${d.day} ${d.items.join("；")}`));
  } else {
    L.push("狀態：沒有特別記錄");
  }
  L.push(`便便：${sum.pottys} 次${sum.pottyBad ? `，異常 ${sum.pottyBad} 次` : ""}${sum.pottyDist.length ? `（${fmtTally(sum.pottyDist)}）` : ""}`);
  if (sum.meds) L.push(`餵藥：${sum.meds} 次${sum.medNames.length ? `（${fmtTally(sum.medNames)}）` : ""}`);
  if (sum.supps) L.push(`營養品：${sum.supps} 次`);
  L.push(`吃飯：${sum.meals} 餐（平均 ${sum.mealsPerDay} 餐/天）${sum.foods.length ? `；${fmtTally(sum.foods)}` : ""}`);
  L.push(`活動：${sum.walks} 次・共 ${sum.walkMin} 分鐘（平均 ${sum.walkMinPerDay} 分/天）${sum.walkKinds.length ? `；${fmtTally(sum.walkKinds)}` : ""}`);
  if (sum.weight) {
    const diff = sum.prevWeight ? (sum.weight.kg - sum.prevWeight.kg).toFixed(1) : null;
    L.push(`體重：${sum.weight.kg} kg（${sum.weight.date}${diff && Number(diff) !== 0 ? `，較上次 ${diff > 0 ? "+" : ""}${diff}` : ""}）`);
  }
  if (sum.temps.length) L.push(`體溫：${sum.temps.map((t) => `${t.c}°C（${t.date}）`).join("、")}`);
  if (sum.visits.length) L.push(`就診：${sum.visits.map((v) => `${v.date} ${v.clinic || ""}${v.reason ? ` ${v.reason}` : ""}`.trim()).join("／")}`);
  L.push(`紀錄天數：${sum.recordedDays}/${sum.days} 天，共 ${sum.total} 筆`);
  return L.join("\n");
}

function WeekSummary({ logs, med, prof }) {
  const sum = useMemo(() => weekSummary(logs, med), [logs, med]);
  const [open, setOpen] = useState(false); // 平時收合，需要時才展開
  const [copied, setCopied] = useState("");
  const copy = async () => {
    const text = summaryText(sum, prof?.name);
    try {
      await navigator.clipboard.writeText(text);
      setCopied("已複製，可貼到 LINE 或筆記");
    } catch {
      setCopied("複製失敗，請長按下方內容選取");
    }
    setTimeout(() => setCopied(""), 3000);
  };
  const row = (label, node) => (
    <div className="wkRow"><span className="wkLabel">{label}</span><span className="wkVal">{node}</span></div>
  );
  const diff = sum.weight && sum.prevWeight ? +(sum.weight.kg - sum.prevWeight.kg).toFixed(1) : null;

  return (
    <>
      <div className="secHead">
        <button className="wkToggle" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          <span className={open ? "wkCaret open" : "wkCaret"}>▸</span>
          <span className="dayHead">近 7 天摘要（{md(sum.from)}–{md(sum.to)}）</span>
        </button>
        {open && <button className="mini" onClick={copy}>複製文字</button>}
      </div>
      {open && copied && <p className="formHint">{copied}</p>}
      {open && (
      <div className="wkCard">
        {sum.total === 0 ? (
          <p className="wkEmpty">這七天還沒有紀錄。</p>
        ) : (
          <>
            {row("狀態", sum.condDays.length
              ? <div className="wkDays">
                  {sum.condDays.map((d) => (
                    <div className="wkDay" key={d.day}>
                      <span className="wkDayDate">{d.day}</span>
                      <span className="wkDayText">{d.items.join("；")}</span>
                    </div>
                  ))}
                </div>
              : <em>沒有特別記錄</em>)}
            {row("便便", <>{sum.pottys} 次
              {sum.pottyBad > 0 && <span className="wkWarn">・異常 {sum.pottyBad} 次</span>}
              {sum.pottyDist.length > 0 && <><br /><em>{fmtTally(sum.pottyDist)}</em></>}</>)}
            {(sum.meds > 0 || sum.supps > 0) && row("用藥", <>
              {sum.meds > 0 && <>餵藥 {sum.meds} 次{sum.medNames.length > 0 && <em>（{fmtTally(sum.medNames)}）</em>}</>}
              {sum.meds > 0 && sum.supps > 0 && <br />}
              {sum.supps > 0 && <>營養品 {sum.supps} 次</>}
            </>)}
            {row("吃飯", <>{sum.meals} 餐<em>（平均 {sum.mealsPerDay} 餐/天）</em>
              {sum.foods.length > 0 && (
                <div className="wkChips">
                  {sum.foods.map(([k, n]) => (
                    <span className="wkChip" key={k}>{k}{n > 1 && <b>×{n}</b>}</span>
                  ))}
                </div>
              )}</>)}
            {row("活動", <>{sum.walks} 次・共 {sum.walkMin} 分鐘
              <em>（平均 {sum.walkMinPerDay} 分/天）</em>
              {sum.walkKinds.length > 0 && <><br /><em>{fmtTally(sum.walkKinds)}</em></>}</>)}
            {sum.weight && row("體重", <>{sum.weight.kg} kg
              <em>（{sum.weight.date}{diff ? `，較上次 ${diff > 0 ? "+" : ""}${diff}` : ""}）</em></>)}
            {sum.temps.length > 0 && row("體溫", sum.temps.map((t) => `${t.c}°C（${t.date}）`).join("、"))}
            {sum.visits.length > 0 && row("就診", sum.visits.map((v) => `${v.date} ${v.clinic || ""} ${v.reason || ""}`.trim()).join("／"))}
            {row("紀錄", <em>{sum.recordedDays}/{sum.days} 天有紀錄，共 {sum.total} 筆</em>)}
          </>
        )}
      </div>
      )}
    </>
  );
}

/* ============ 操作用線條 icon ============ */
/* 分類（吃飯/活動/…）維持 emoji 當識別；編輯、刪除、複製、更多、麥克風這類
   「操作」統一用單色線條 icon，跟 emoji 分工，畫面才不會雜。 */
const ICONS = {
  more: <><circle cx="5" cy="12" r="1.7" /><circle cx="12" cy="12" r="1.7" /><circle cx="19" cy="12" r="1.7" /></>,
  edit: <path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" fill="none" />,
  trash: <path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14M10 11v6M14 11v6" fill="none" />,
  mic: <path d="M12 3a3 3 0 0 1 3 3v6a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3ZM5 11a7 7 0 0 0 14 0M12 18v3M8 21h8" fill="none" />,
  copy: <path d="M9 9h10v12H9zM5 15V3h10" fill="none" />,
};
function Ico({ name, size = 18 }) {
  return (
    <svg className="ico" width={size} height={size} viewBox="0 0 24 24" fill="currentColor"
      stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {ICONS[name]}
    </svg>
  );
}

/* ============ 今天：時間群組列表（長壓編輯/刪除、拖拉排序） ============ */
function LogRow({ r, onMenu, onCopy, dragHandle, rowRef, dragging, dragStyle }) {
  const timer = useRef(null);
  const start = () => { clearTimeout(timer.current); timer.current = setTimeout(() => onMenu(r.id), 450); };
  const cancel = () => clearTimeout(timer.current);
  return (
    <div ref={rowRef} className={dragging ? "lrow dragging" : "lrow"}
      style={dragStyle}
      onPointerDown={start} onPointerUp={cancel} onPointerLeave={cancel}
      onContextMenu={(e) => { e.preventDefault(); cancel(); onMenu(r.id); }}>
      {dragHandle && (
        <span className="lGrip"
          onPointerDown={(e) => { e.stopPropagation(); cancel(); dragHandle.onDown(e); }}
          onPointerMove={dragHandle.onMove}
          onPointerUp={dragHandle.onUp}
          onPointerCancel={dragHandle.onUp}>⠿</span>
      )}
      <span className="lIcon">{TYPE_META[r.type]?.icon || "📝"}</span>
      <div className="lBody">
        <div className="lTitle">{recTitle(r)}</div>
        {recSub(r) && <div className="lSub">{recSub(r)}</div>}
      </div>
      {COPYABLE.includes(r.type) && onCopy && (
        <button className="lCopy" title="再記一筆相同內容"
          onPointerDown={(e) => { e.stopPropagation(); cancel(); }}
          onClick={(e) => { e.stopPropagation(); onCopy(r); }}><Ico name="copy" size={16} /></button>
      )}
      <span className="lBy">{r.by}</span>
      {/* 可見的入口：家人不會猜到要長壓，長壓仍保留當捷徑 */}
      <button className="lMore" title="編輯或刪除"
        onPointerDown={(e) => { e.stopPropagation(); cancel(); }}
        onClick={(e) => { e.stopPropagation(); onMenu(r.id); }}><Ico name="more" size={18} /></button>
    </div>
  );
}

/** 同一時間群組：群組以錨點（組內第一筆）時間為代表，拖拉排序放手時整組貼齊
 *  錨點的分鐘、以毫秒差表達順序。拖曳中只用 transform 位移做視覺預覽
 *  （依實際量到的列高計算，不假設等高），真正的順序放手才更新，畫面不會邊拖邊跳。 */
function TimeGroupCard({ items, onMenu, onCopy, onReorder }) {
  const [order, setOrder] = useState(items.map((x) => x.id));
  useEffect(() => { setOrder(items.map((x) => x.id)); }, [items]);
  const rowRefs = useRef(new Map());
  const [drag, setDrag] = useState(null); // { id, startY, dy, rects: Map<id,{top,height}>, overIndex }
  const byId = useMemo(() => new Map(items.map((x) => [x.id, x])), [items]);

  const onDown = (id) => (e) => {
    if (items.length < 2) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const rects = new Map();
    order.forEach((oid) => {
      const el = rowRefs.current.get(oid);
      if (el) { const b = el.getBoundingClientRect(); rects.set(oid, { top: b.top, height: b.height }); }
    });
    setDrag({ id, startY: e.clientY, dy: 0, rects, overIndex: order.indexOf(id) });
  };
  const onMove = (e) => {
    if (!drag) return;
    const dy = e.clientY - drag.startY;
    const draggedRect = drag.rects.get(drag.id);
    const draggedCenter = draggedRect.top + draggedRect.height / 2 + dy;
    const others = order.filter((o) => o !== drag.id);
    let overIndex = 0;
    others.forEach((oid) => {
      const r = drag.rects.get(oid);
      if (r && draggedCenter > r.top + r.height / 2) overIndex++;
    });
    setDrag((d) => (d ? { ...d, dy, overIndex } : d));
  };
  const onUp = () => {
    if (!drag) return;
    const { id, overIndex } = drag;
    const others = order.filter((o) => o !== id);
    const next = [...others.slice(0, overIndex), id, ...others.slice(overIndex)];
    setDrag(null);
    setOrder(next);
    if (next.join() !== order.join()) {
      // 整組貼齊錨點（組內最舊那筆）的分鐘，順序用毫秒差表達；顯示時間全組一致＝錨點時間
      const anchorTs = items[items.length - 1].ts;
      const floor = Math.floor(anchorTs / 60000) * 60000;
      onReorder(next.map((oid, i) => ({ id: oid, ts: floor + (next.length - 1 - i) })));
    }
  };

  return (
    <div className="tCard">
      {order.map((id, slot) => {
        const r = byId.get(id);
        if (!r) return null;
        let dragStyle, dragging = false;
        if (drag?.id === id) {
          dragging = true;
          dragStyle = { transform: `translateY(${drag.dy}px)`, transition: "none", zIndex: 5 };
        } else if (drag) {
          const others = order.filter((o) => o !== drag.id);
          const p = others.indexOf(id);
          const targetSlot = p < drag.overIndex ? p : p + 1;
          const shift = targetSlot - slot;
          const h = drag.rects.get(drag.id)?.height || 0;
          dragStyle = { transform: shift ? `translateY(${shift * h}px)` : "none", transition: "transform .16s ease" };
        }
        return (
          <LogRow key={id} r={r} onMenu={onMenu} onCopy={onCopy}
            rowRef={(el) => { if (el) rowRefs.current.set(id, el); else rowRefs.current.delete(id); }}
            dragHandle={items.length > 1 && r.type !== "visit" ? { onDown: onDown(id), onMove, onUp } : null}
            dragging={dragging} dragStyle={dragStyle} />
        );
      })}
    </div>
  );
}

function TodayGroups({ logs, onMenu, onCopy, onReorder }) {
  if (!logs.length)
    return <Empty text="今天還沒有紀錄。" />;
  const groups = [];
  logs.forEach((r) => {
    const g = groups[groups.length - 1];
    if (g && g.lastTs - r.ts <= GROUP_GAP_MS) { g.items.push(r); g.lastTs = r.ts; }
    else groups.push({ items: [r], lastTs: r.ts });
  });
  return (
    <>
      {groups.map((g, i) => (
        <div key={i} className="tGroup">
          <div className="tTime">{g.items[g.items.length - 1].allDay ? "全天" : fmtTime(g.items[g.items.length - 1].ts)}</div>
          <TimeGroupCard items={g.items} onMenu={onMenu} onCopy={onCopy} onReorder={onReorder} />
        </div>
      ))}
    </>
  );
}

/* ============ 快速記錄面板（bottom sheet，依設計 handoff） ============ */
/** 下滑關閉手勢：面板捲到頂時往下拖跟手移動，超過門檻放手滑出關閉，否則彈回。
 *  用原生 touch 事件（React 的 touchmove 是 passive，擋不住捲動）。 */
function useSheetDrag(onClose) {
  const ref = useRef(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let startY = 0, dy = 0, dragging = false, eligible = false, closing = false;
    const onStart = (e) => {
      if (closing) return;
      eligible = el.scrollTop <= 0;
      startY = e.touches[0].clientY;
      dy = 0; dragging = false;
    };
    const onMove = (e) => {
      if (!eligible || closing) return;
      const d = e.touches[0].clientY - startY;
      if (!dragging) {
        if (d < -8) { eligible = false; return; } // 往上＝要捲內容，不攔
        if (d <= 8) return;
        dragging = true;
        el.style.transition = "none";
      }
      dy = Math.max(0, d);
      if (e.cancelable) e.preventDefault();
      el.style.transform = `translateY(${dy}px)`;
    };
    const onEnd = () => {
      if (!dragging || closing) return;
      dragging = false;
      if (dy > 90) {
        closing = true;
        el.style.transition = "transform .18s ease-in";
        el.style.transform = "translateY(105%)";
        setTimeout(onClose, 170);
      } else {
        el.style.transition = "transform .2s ease-out";
        el.style.transform = "";
        setTimeout(() => { el.style.transition = ""; }, 220);
      }
      dy = 0;
    };
    el.addEventListener("touchstart", onStart, { passive: true });
    el.addEventListener("touchmove", onMove, { passive: false });
    el.addEventListener("touchend", onEnd);
    el.addEventListener("touchcancel", onEnd);
    return () => {
      el.removeEventListener("touchstart", onStart);
      el.removeEventListener("touchmove", onMove);
      el.removeEventListener("touchend", onEnd);
      el.removeEventListener("touchcancel", onEnd);
    };
  }, [onClose]);
  return ref;
}

/** 面板裡的一排單選（可帶「自訂」輸入）。編輯時帶入的值不在預設選項裡就直接進自訂模式。 */
function useSegRow(opts, custom, initial) {
  const isCustom = !!(custom && initial && !(opts || []).includes(initial));
  const [sel, setSel] = useState(isCustom ? null : initial ?? null);
  const [customOn, setCustomOn] = useState(isCustom);
  const [customVal, setCustomVal] = useState(
    isCustom ? (custom.inputType === "number" ? String(parseInt(initial) || "") : initial) : ""
  );
  const value = customOn
    ? (custom?.inputType === "number" ? `${parseInt(customVal) || ""} 分鐘` : String(customVal).trim())
    : sel;
  return { sel, setSel, customOn, setCustomOn, customVal, setCustomVal, value,
    empty: customOn && !String(customVal).trim() };
}

/** 自訂項目的移除鈕：第一下變「確定?」，2.5 秒內再點才真的移除 */
function ChipDel({ label, onDel }) {
  const [arm, setArm] = useState(false);
  const t = useRef(null);
  useEffect(() => () => clearTimeout(t.current), []);
  return (
    <span className={arm ? "mgChip arm" : "mgChip"}>
      {label}
      <button className="mgX" aria-label={`移除 ${label}`}
        onClick={() => {
          if (arm) { clearTimeout(t.current); setArm(false); onDel(); return; }
          setArm(true);
          t.current = setTimeout(() => setArm(false), 2500);
        }}>{arm ? "確定?" : "×"}</button>
    </span>
  );
}

function QuickSheet({ q, onSave, onClose, extraChips, onAddChip, onDelChip }) {
  const cfg = QUICK_CFG[q.type];
  const chipOpts = cfg.chips ? [...cfg.chips, ...(extraChips || [])] : null;
  const g1 = useSegRow(cfg.seg, cfg.customSeg, q.seg);
  const g2 = useSegRow(cfg.seg2, cfg.customSeg2, q.seg2);
  const [chips, setChips] = useState(q.chips || []);
  const [note, setNote] = useState(q.note || "");
  const [at, setAt] = useState(q.at || "");
  // 內容標籤直接寫進備註（吃飯用）：從備註文字切 token 判斷選中狀態，切換時增減 token
  const [chipCustomOn, setChipCustomOn] = useState(false);
  const [chipCustomVal, setChipCustomVal] = useState("");
  // 備註可能被標籤堆得很長：欄位自動長高讓內容看得見，游標一律停在最後好接著打
  const noteRef = useRef(null);
  const caretToEnd = () => {
    const el = noteRef.current;
    if (!el) return;
    const n = el.value.length;
    try { el.setSelectionRange(n, n); } catch { /* 部分瀏覽器在未聚焦時不允許 */ }
    el.scrollTop = el.scrollHeight;
  };
  useEffect(() => {
    const el = noteRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 132)}px`;
  }, [note]);
  const noteTokens = note.split("、").map((s) => s.trim()).filter(Boolean);
  const toggleNoteChip = (c) => {
    setNote(noteTokens.includes(c) ? noteTokens.filter((x) => x !== c).join("、") : [...noteTokens, c].join("、"));
    setTimeout(caretToEnd, 0); // 等 React 寫回 DOM 再移游標
  };
  const addCustomChip = () => {
    const v = chipCustomVal.trim();
    if (!v) return;
    if (!chipOpts.includes(v)) onAddChip?.(v);
    if (!noteTokens.includes(v)) setNote([...noteTokens, v].join("、"));
    setChipCustomVal("");
    setChipCustomOn(false);
    setTimeout(caretToEnd, 0);
  };
  const editing = !!q.editId;
  const panelRef = useSheetDrag(onClose);
  // 編輯既有日誌時不提供「看診」（那是健康頁的就診資料，不是日誌）
  const segOpts = editing && q.type === "health" ? cfg.seg.filter((s) => s !== "看診") : cfg.seg;

  const segRow = (name, opts, custom, g) => (
    <>
      <div className="qsField">{name}</div>
      <div className="qsSegRow">
        {opts.map((s) => (
          <button key={s} className={!g.customOn && g.sel === s ? "qsSeg on" : "qsSeg"}
            onClick={() => { g.setSel(s); g.setCustomOn(false); }}>{s}</button>
        ))}
        {custom && (
          <button className={g.customOn ? "qsSeg on" : "qsSeg"}
            onClick={() => g.setCustomOn(true)}>自訂</button>
        )}
      </div>
      {g.customOn && (
        <input className="qsNote" type={custom.inputType} min="1" autoFocus
          value={g.customVal} onChange={(e) => g.setCustomVal(e.target.value)}
          placeholder={custom.placeholder} />
      )}
    </>
  );

  useEffect(() => {
    const h = (e) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onClose]);

  return (
    <div className="qsWrap">
      <div className="qsBack" onClick={onClose} />
      <div className="qsPanel" ref={panelRef}>
        <div className="qsHandle" />
        <div className="qsHead">
          <span className="qsIcon">{cfg.icon}</span>
          <span className="qsTitle">{editing ? "編輯・" : ""}{cfg.label}</span>
          <span className="qsNow">{fmtTime(at ? new Date(at).getTime() : Date.now())}</span>
        </div>
        {segOpts && segRow(cfg.segName, segOpts, cfg.customSeg, g1)}
        {cfg.seg2 && segRow(cfg.seg2Name, cfg.seg2, cfg.customSeg2, g2)}
        {cfg.chips && (
          <>
            <div className="qsField">{cfg.chipsName}</div>
            <div className="qsChipRow">
              {chipOpts.map((c) => (
                <button key={c}
                  className={(cfg.chipsToNote ? noteTokens.includes(c) : chips.includes(c)) ? "qsChip on" : "qsChip"}
                  onClick={() => cfg.chipsToNote
                    ? toggleNoteChip(c)
                    : setChips(chips.includes(c) ? chips.filter((x) => x !== c) : [...chips, c])}>{c}</button>
              ))}
              {cfg.chipsToNote && (
                <button className={chipCustomOn ? "qsChip on" : "qsChip"}
                  onClick={() => setChipCustomOn((v) => !v)}>自訂</button>
              )}
            </div>
            {cfg.chipsToNote && chipCustomOn && (
              <>
                <div className="row">
                  <input className="input" style={{ flex: 1, marginBottom: 0 }} autoFocus
                    value={chipCustomVal} onChange={(e) => setChipCustomVal(e.target.value)}
                    placeholder="輸入自訂內容" onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addCustomChip(); } }} />
                  <button className="opt" onClick={addCustomChip}>加入</button>
                </div>
                {(extraChips || []).length > 0 && onDelChip && (
                  <>
                    <div className="qsField mgHint">自訂項目</div>
                    <div className="qsChipRow">
                      {extraChips.map((c) => (
                        <ChipDel key={c} label={c} onDel={() => onDelChip(c)} />
                      ))}
                    </div>
                  </>
                )}
              </>
            )}
          </>
        )}
        <textarea ref={noteRef} className="qsNote qsNoteArea" rows={1} value={note}
          onChange={(e) => setNote(e.target.value)} onFocus={caretToEnd} placeholder="備註⋯" />
        <div className="qsField">時間</div>
        <input className="qsNote qsTimeInput" type="datetime-local" value={at}
          placeholder="例：上午 09:30" onChange={(e) => setAt(e.target.value)} />
        <button className="qsSave" disabled={g1.empty || g2.empty}
          onClick={() => onSave({ seg: g1.value, seg2: g2.value, chips, note, at })}>
          {editing ? "更新紀錄" : "儲存紀錄"}
        </button>
      </div>
    </div>
  );
}

/* ============ 語音記錄面板 ============ */
const SPEECH_API = typeof window !== "undefined"
  && (window.SpeechRecognition || window.webkitSpeechRecognition);
const SPEECH_ERR = {
  "not-allowed": "麥克風被擋住了。到手機設定裡允許這個網站使用麥克風後再試。",
  "service-not-allowed": "系統不允許語音辨識。iPhone 請到「設定 → 一般 → 鍵盤」開啟「聽寫」。",
  "no-speech": "沒有聽到聲音，再說一次看看。",
  "audio-capture": "找不到麥克風。",
  network: "語音辨識需要連上網路，目前連不到。",
};

/** 說完手動確認再記錄：辨識中的文字即時顯示，且可直接改字（辨識錯字不用重錄）。 */
function VoiceSheet({ onSubmit, onClose }) {
  const [text, setText] = useState("");
  const [interim, setInterim] = useState("");
  const [listening, setListening] = useState(false);
  const [err, setErr] = useState(SPEECH_API ? "" : "這個瀏覽器不支援語音輸入，可以直接打字記錄。");
  const recRef = useRef(null);
  const panelRef = useSheetDrag(onClose);

  const stop = () => { try { recRef.current?.stop(); } catch { /* 已停掉 */ } };

  const start = () => {
    if (!SPEECH_API) return;
    setErr(""); setInterim("");
    const rec = new SPEECH_API();
    rec.lang = "zh-TW";
    rec.interimResults = true;   // 邊說邊出字（iOS 可能只給最後結果）
    rec.continuous = true;
    rec.onresult = (e) => {
      let fin = "", tmp = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) fin += r[0].transcript; else tmp += r[0].transcript;
      }
      if (fin) setText((t) => (t + fin).trim());
      setInterim(tmp);
    };
    rec.onerror = (e) => { setErr(SPEECH_ERR[e.error] || `語音辨識失敗（${e.error}）`); setListening(false); };
    rec.onend = () => { setListening(false); setInterim(""); };
    recRef.current = rec;
    try { rec.start(); setListening(true); } catch { setErr("無法啟動語音辨識，請再試一次。"); }
  };

  // 一打開就開始聽（開啟動作本身就是使用者手勢，iOS 才會放行）
  useEffect(() => { start(); return () => stop(); }, []);
  useEffect(() => {
    const h = (e) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onClose]);

  const full = (text + (interim ? ` ${interim}` : "")).trim();
  return (
    <div className="qsWrap">
      <div className="qsBack" onClick={onClose} />
      <div className="qsPanel" ref={panelRef}>
        <div className="qsHandle" />
        <div className="qsHead">
          <span className={listening ? "qsIcon micLive" : "qsIcon"}>🎤</span>
          <span className="qsTitle">語音記錄</span>
          <span className="qsNow">{listening ? "聆聽中…" : "已停止"}</span>
        </div>
        <textarea className="qsNote voiceText" rows={3} value={full}
          onChange={(e) => { setText(e.target.value); setInterim(""); }}
          placeholder="例：剛剛餵了晚餐雞肉／帶去散步三十分鐘" />
        {err && <p className="voiceErr">{err}</p>}
        <div className="voiceBtns">
          <button className="voiceMini" onClick={() => (listening ? stop() : start())}>
            {listening ? "⏹ 停止" : "🎤 繼續錄"}
          </button>
          <button className="voiceMini" onClick={() => { setText(""); setInterim(""); }}>清空</button>
        </div>
        <button className="qsSave" disabled={!full}
          onClick={() => { stop(); onSubmit(full); }}>確認記錄</button>
      </div>
    </div>
  );
}

function WeightForm({ med, initial, onSave }) {
  const last = med.weights?.[med.weights.length - 1];
  const [kg, setKg] = useState(initial?.kg ?? "");
  const [date, setDate] = useState(initial?.date || today());
  return (
    <>
      {!initial && <p className="formHint">{last ? `上次 ${last.kg} kg（${last.date}）` : "還沒有體重紀錄"}</p>}
      <label className="lab">日期<input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label>
      <input className="input" type="number" step="0.1" value={kg} onChange={(e) => setKg(e.target.value)} placeholder="公斤" />
      <button className="primary" disabled={!kg || !date} onClick={() => onSave({ date, kg: Number(kg) })}>
        {initial ? "儲存修改" : "記下體重"}
      </button>
    </>
  );
}

const TEMP_LO = 37.5, TEMP_HI = 39.2; // 犬隻正常肛溫範圍（僅顯示提示，不影響任何數值）
function TempForm({ med, initial, onSave }) {
  const last = med.temps?.[med.temps.length - 1];
  const [c, setC] = useState(initial?.c ?? "");
  const [date, setDate] = useState(initial?.date || today());
  return (
    <>
      {!initial && last && <p className="formHint">上次 {last.c}°C（{last.date}）</p>}
      <label className="lab">日期<input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label>
      <input className="input" type="number" step="0.1" value={c} onChange={(e) => setC(e.target.value)} placeholder="°C，例如 38.5" />
      <button className="primary" disabled={!c || !date} onClick={() => onSave({ date, c: Number(c) })}>
        {initial ? "儲存修改" : "記下體溫"}
      </button>
    </>
  );
}

/** 名稱＋時間的簡單日誌表單（餵藥／營養品共用） */
/** 每日健康狀態：常見狀況一鍵選，或自訂文字。純紀錄，不影響任何遊戲數值。 */
function CondForm({ onSubmit }) {
  const [custom, setCustom] = useState("");
  const [note, setNote] = useState("");
  const [at, setAt] = useState("");
  return (
    <>
      <Row>
        {["正常", "皮膚搔癢", "食慾不振", "精神不佳", "嘔吐", "咳嗽"].map((s) => (
          <button key={s} className="opt"
            onClick={() => onSubmit({ type: "cond", val: s, note, ts: pickTs(at) })}>{s}</button>
        ))}
      </Row>
      <input className="input" value={custom} onChange={(e) => setCustom(e.target.value)}
        placeholder="其他狀況" />
      <input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="補充說明" />
      <TimePick value={at} onChange={setAt} />
      {custom.trim() && (
        <button className="primary"
          onClick={() => onSubmit({ type: "cond", val: custom.trim(), note, ts: pickTs(at) })}>
          記下「{custom.trim()}」
        </button>
      )}
    </>
  );
}

/** 主畫面「健康」快捷鍵：狀態／體重／體溫／餵藥／營養品／疫苗驅蟲／就診 一次到位 */
/* ============ 分頁：今天 ============ */
const ENTRY_OPTS = {
  meal: ["早餐", "晚餐", "點心"],
  potty: ["尿尿", "正常", "偏軟", "偏硬", "腹瀉", "有血"],
  care: ["洗澡", "剪指甲", "刷牙", "清耳朵", "梳毛"],
};

function EntryEditForm({ l, onSave }) {
  const [val, setVal] = useState(String(l.val ?? ""));
  const [note, setNote] = useState(l.note || "");
  const [at, setAt] = useState(tsToLocalInput(l.ts));
  const [act, setAct] = useState(l.type === "walk" ? l.chips?.[0] || "散步" : ""); // 活動種類
  const fixedVal = l.type === "train"; // 改技能會讓輪數對不上，只開放改時間

  return (
    <div className="inlineForm">
      {ENTRY_OPTS[l.type] && (
        <Row>
          {ENTRY_OPTS[l.type].map((o) => (
            <button key={o} className={val === o ? "opt on" : "opt"} onClick={() => setVal(o)}>{o}</button>
          ))}
        </Row>
      )}
      {l.type === "walk" && (
        <>
          <Row>
            {["散步", "室內玩", "出去玩"].map((o) => (
              <button key={o} className={act === o ? "opt on" : "opt"} onClick={() => setAct(o)}>{o}</button>
            ))}
          </Row>
          <input className="input" value={act} onChange={(e) => setAct(e.target.value)} placeholder="活動種類" />
          <input className="input" type="number" value={val} onChange={(e) => setVal(e.target.value)} placeholder="分鐘" />
        </>
      )}
      {(l.type === "med" || l.type === "supp" || l.type === "cond") && (
        <input className="input" value={val} onChange={(e) => setVal(e.target.value)}
          placeholder={l.type === "cond" ? "狀況描述" : "名稱與劑量"} />
      )}
      {!fixedVal && (
        <input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="備註" />
      )}
      <label className="lab">時間
        <input className="input" type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} />
      </label>
      <button className="primary"
        disabled={!fixedVal && ((l.type === "walk" && !(Number(val) > 0)) || ((l.type === "med" || l.type === "supp" || l.type === "cond") && !val.trim()))}
        onClick={() => onSave({
          ...(fixedVal ? {} : { val: l.type === "walk" ? Number(val) : val.trim ? val.trim() : val, note }),
          ...(l.type === "walk" ? { chips: act.trim() ? [act.trim()] : [] } : {}),
          ts: at ? new Date(at).getTime() : l.ts,
        })}>儲存修改</button>
    </div>
  );
}

function EntryRow({ l, onDelete, onEdit, onOpenEdit, onCopy }) {
  const [editing, setEditing] = useState(false);
  const [confirmDel, setConfirmDel] = useState(false);
  const askDelete = () => {
    if (confirmDel) { onDelete(l.id); return; }
    setConfirmDel(true);
    setTimeout(() => setConfirmDel(false), 2500); // 沒接著點就自動還原
  };
  return (
    <>
      <div className="entry">
        <span className="entryIcon">{TYPE_META[l.type]?.icon}</span>
        <span className="entryTime">
          {l.allDay ? "全天" : new Date(l.ts).toLocaleTimeString("zh-TW", { hour: "2-digit", minute: "2-digit" })}
        </span>
        <span className="entryBody">
          {recTitle(l)}
          {recSub(l) ? <small> · {recSub(l)}</small> : null}
        </span>
        <span className="entryBy">{l.by}</span>
        {COPYABLE.includes(l.type) && onCopy && (
          <button className="entryCopy" title="以現在時間再記一筆相同內容" onClick={() => onCopy(l)}>⧉</button>
        )}
        {onEdit && (
          <button className="del" title="修改"
            onClick={() => (canEdit(l.type) && onOpenEdit ? onOpenEdit(l) : setEditing(!editing))}>
            <Ico name="edit" size={15} />
          </button>
        )}
        {onDelete && (
          <button className={confirmDel ? "del confirm" : "del"} onClick={askDelete} aria-label="刪除">
            {confirmDel ? "確定?" : "×"}
          </button>
        )}
      </div>
      {editing && onEdit && (
        <EntryEditForm l={l} onSave={async (patch) => { await onEdit(l.id, patch); setEditing(false); }} />
      )}
    </>
  );
}

/* ============ 病歷匯入 ============ */
const IMPORT_TYPES = {
  vax: {
    label: "疫苗/驅蟲",
    example: "八合一疫苗, 2024-06-01, 365",
  },
  visit: {
    label: "就診",
    example: "2024-03-02, 大安動物醫院, 皮膚過敏, 類固醇藥膏",
  },
  weight: {
    label: "體重",
    example: "2024-05-01, 12.3",
  },
};

/** 接受 2024-06-01 / 2024/6/1 / 2024.6.1，統一成 YYYY-MM-DD；無效回傳 null。 */
function normDate(s) {
  const m = String(s).trim().match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (!m) return null;
  const [, y, mo, d] = m;
  const date = new Date(Number(y), Number(mo) - 1, Number(d));
  if (date.getMonth() !== Number(mo) - 1 || date.getDate() !== Number(d)) return null;
  return `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** 解析匯入文字。回傳 { rows, errors }；rows 已含 dup 標記。 */
function parseImport(type, text, med) {
  const dupKeys = new Set(
    type === "vax" ? (med.vax || []).map((v) => `${v.name}|${v.date}`)
    : type === "visit" ? (med.visits || []).map((v) => `${v.date}|${v.reason}`)
    : (med.weights || []).map((w) => `${w.date}|${w.kg}`)
  );
  const rows = [], errors = [];
  text.split("\n").forEach((raw, i) => {
    const line = raw.trim();
    if (!line) return;
    const parts = line.split(/[,，\t]/).map((p) => p.trim());
    const err = (msg) => errors.push({ line: i + 1, msg, raw: line });

    if (type === "vax") {
      const [name, dateRaw, cycleRaw] = parts;
      const date = normDate(dateRaw || "");
      const cycleDays = Number(cycleRaw);
      if (!name || !date || !cycleRaw || !Number.isFinite(cycleDays) || cycleDays <= 0)
        return err("格式：名稱, 日期, 週期天數");
      rows.push({ name, date, cycleDays, dup: dupKeys.has(`${name}|${date}`) });
    } else if (type === "visit") {
      const [dateRaw, clinic, reason, medNote] = parts;
      const date = normDate(dateRaw || "");
      if (!date || !reason) return err("格式：日期, 醫院, 主訴, 用藥（選填）");
      rows.push({ date, clinic: clinic || "", reason, med: medNote || "", dup: dupKeys.has(`${date}|${reason}`) });
    } else {
      const [dateRaw, kgRaw] = parts;
      const date = normDate(dateRaw || "");
      const kg = Number(kgRaw);
      if (!date || !Number.isFinite(kg) || kg <= 0) return err("格式：日期, 公斤");
      rows.push({ date, kg, dup: dupKeys.has(`${date}|${kg}`) });
    }
  });
  return { rows, errors };
}

function ImportForm({ med, onImport }) {
  const [type, setType] = useState("vax");
  const [text, setText] = useState("");
  const meta = IMPORT_TYPES[type];
  const { rows, errors } = useMemo(() => parseImport(type, text, med), [type, text, med]);
  const fresh = rows.filter((r) => !r.dup);
  const dups = rows.length - fresh.length;

  return (
    <div className="inlineForm">
      <Row>
        {Object.entries(IMPORT_TYPES).map(([k, m]) => (
          <button key={k} className={type === k ? "opt on" : "opt"}
            onClick={() => { setType(k); setText(""); }}>{m.label}</button>
        ))}
      </Row>
      <textarea className="input importBox" rows={5} value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={meta.example} />
      {errors.map((e) => (
        <p key={e.line} className="importErr">第 {e.line} 行「{e.raw}」看不懂 —— {e.msg}</p>
      ))}
      {rows.length > 0 && (
        <div className="importPreview">
          {rows.map((r, i) => (
            <div key={i} className={r.dup ? "importRow dup" : "importRow"}>
              {type === "vax" && <>「{r.name}」 {r.date} · 每 {r.cycleDays} 天</>}
              {type === "visit" && <>{r.date} {r.clinic} — {r.reason}{r.med ? `（${r.med}）` : ""}</>}
              {type === "weight" && <>{r.date} · {r.kg} kg</>}
              {r.dup && <small> 已存在，會略過</small>}
            </div>
          ))}
        </div>
      )}
      <button className="primary" disabled={!fresh.length || errors.length > 0}
        onClick={() => { onImport(type, fresh); setText(""); }}>
        匯入 {fresh.length} 筆{dups > 0 ? `（略過重複 ${dups} 筆）` : ""}
      </button>
    </div>
  );
}

/* ============ 健康：便便與飲食 ============ */
const ST_RANGES = [["30", "近 30 天"], ["90", "近 90 天"], ["all", "全部"]];
const WEEKDAY = "日一二三四五六";
/** "YYYY-MM-DD" → "M/D" */
const stMd = (key) => { const [, m, d] = key.split("-").map(Number); return `${m}/${d}`; };
/** "YYYY-MM-DD" → "M/D（週X）" */
const stMdw = (key) => {
  const [y, m, d] = key.split("-").map(Number);
  return `${m}/${d}（${WEEKDAY[new Date(y, m - 1, d).getDay()]}）`;
};
const stFromTs = (range) => {
  if (range === "all") return 0;
  const n = new Date();
  return new Date(n.getFullYear(), n.getMonth(), n.getDate() - (range === "30" ? 29 : 89)).getTime();
};
const stDelta = (delta) => {
  const n = Math.round(Math.abs(delta) * 100);
  const text = n === 0 ? "0%" : `${delta < 0 ? "−" : "+"}${n}%`;
  const cls = delta >= 0.15 ? "stDelta up" : delta < 0 ? "stDelta dn" : "stDelta";
  return <span className={cls}>{text}</span>;
};

function StoolFoodView() {
  const [open, setOpen] = useState(false);
  const [range, setRange] = useState("90");
  const [res, setRes] = useState(null); // { range, data } | { range, error }
  const [allFoods, setAllFoods] = useState(false);
  const [moreDays, setMoreDays] = useState(false);
  const [openMeals, setOpenMeals] = useState(() => new Set());

  useEffect(() => {
    if (!open || res?.range === range) return;
    let alive = true;
    setRes(null);
    (async () => {
      try {
        const fromTs = stFromTs(range);
        const toTs = Date.now();
        const rows = await storage.history(Math.max(0, fromTs - 86400000), toTs);
        const data = analyzeStoolFood(rows, { fromTs, toTs, minDays: 5 });
        if (alive) setRes({ range, data });
      } catch {
        if (alive) setRes({ range, error: true });
      }
    })();
    return () => { alive = false; };
  }, [open, range]); // eslint-disable-line react-hooks/exhaustive-deps

  const pickRange = (r) => {
    if (r === range) return;
    setRange(r);
    setAllFoods(false);
    setMoreDays(false);
    setOpenMeals(new Set());
  };
  const toggleMeal = (k) => setOpenMeals((s) => {
    const n = new Set(s);
    if (n.has(k)) n.delete(k); else n.add(k);
    return n;
  });

  const mealList = (day, meals, tag) => meals.length ? meals.map((m, i) => {
    const k = `${day}|${tag}|${m.ts}|${i}`;
    const on = openMeals.has(k);
    return (
      <div key={k} className={on ? "stMeal open" : "stMeal"} onClick={() => toggleMeal(k)}>
        <span className="stMealTag">{m.val}</span> {m.note}
      </div>
    );
  }) : <div className="stNone">沒有吃飯紀錄</div>;

  const data = res && res.range === range ? res.data : null;
  const failed = res && res.range === range && res.error;

  let body = null;
  if (failed) body = <p className="stSum">讀取失敗，請稍後再試</p>;
  else if (!data) body = <p className="stSum">載入中…</p>;
  else if (data.stoolDays === 0) body = <p className="stSum">這段期間沒有便便紀錄。</p>;
  else {
    const foods = allFoods ? data.foods : data.foods.slice(0, 10);
    const days = moreDays ? data.diarrheaLog : data.diarrheaLog.slice(0, 5);
    body = (
      <>
        <p className="stSum">
          便便紀錄 {data.stoolDays} 天・異常 {Math.round(data.abnormalRate * 100)}%・拉肚子 {data.diarrheaDays} 天
        </p>
        <div className="stCard">
          <div className="stTitle">可疑食材</div>
          {data.foods.length === 0 ? (
            <p className="stEmpty">還沒有吃過 5 天以上的食材。</p>
          ) : (
            <>
              <div className="stRow stHead">
                <span>食材</span><span>天數</span><span>異常</span><span>比整體</span><span>拉肚</span>
              </div>
              {foods.map((f) => (
                <div className="stRow" key={f.name}>
                  <span>{f.name}</span>
                  <span className="stDaysN">{f.days}</span>
                  <span>{Math.round(f.rate * 100)}%</span>
                  <span>{stDelta(f.delta)}</span>
                  {f.diarrhea > 0 ? <span className="stDia">{f.diarrhea}</span> : <span className="stZero">–</span>}
                </div>
              ))}
              {data.foods.length > 10 && (
                <button className="stMore" onClick={() => setAllFoods((v) => !v)}>
                  {allFoods ? "收合 ▴" : `顯示全部 ${data.foods.length} 種 ▾`}
                </button>
              )}
            </>
          )}
        </div>
        <div className="stCard">
          <div className="stTitle">拉肚子紀錄（{data.diarrheaLog.length} 天）</div>
          {data.diarrheaLog.length === 0 ? (
            <p className="stEmpty">這段期間沒有拉肚子。</p>
          ) : (
            <>
              {days.map((d) => (
                <div className="stDay" key={d.day}>
                  <div className="stDayHead">
                    <span className="stDate">{stMdw(d.day)}</span>
                    <span className="stCount">便便 {d.stools.length} 次</span>
                  </div>
                  {d.stools.map((s, i) => (
                    <div className="stStool" key={`${s.ts}-${i}`}>
                      {fmtTime(s.ts)} {s.val}{s.note ? `・${s.note}` : ""}
                    </div>
                  ))}
                  <div className="stSub">前一天 {stMd(d.prev.day)}</div>
                  {mealList(d.day, d.prev.meals, "prev")}
                  <div className="stSub">當天</div>
                  {mealList(d.day, d.same.meals, "same")}
                </div>
              ))}
              {data.diarrheaLog.length > 5 && (
                <button className="stMore" onClick={() => setMoreDays((v) => !v)}>
                  {moreDays ? "收合 ▴" : "顯示更多 ▾"}
                </button>
              )}
            </>
          )}
        </div>
      </>
    );
  }

  return (
    <>
      <div className="secHead">
        <button className="wkToggle" aria-expanded={open} onClick={() => { if (open) setRes(null); setOpen((v) => !v); }}>
          <span className={open ? "wkCaret open" : "wkCaret"}>▸</span>
          <span className="dayHead">便便與飲食</span>
        </button>
      </div>
      {open && (
        <>
          <div className="rgPills">
            {ST_RANGES.map(([k, label]) => (
              <button key={k} className={range === k ? "rgPill on" : "rgPill"} onClick={() => pickRange(k)}>
                {label}
              </button>
            ))}
          </div>
          {body}
        </>
      )}
    </>
  );
}

/* ============ 分頁：健康 ============ */
function HealthView({ med, prof, logs, onSave, onAddLog }) {
  const [form, setForm] = useState(null);
  const [editing, setEditing] = useState(null); // { kind, item }
  const vax = (med.vax || []).map((v) => {
    const due = new Date(new Date(v.date).getTime() + v.cycleDays * 86400000);
    return { ...v, due: dayKey(due), left: daysBetween(Date.now(), due) };
  }).sort((a, b) => a.left - b.left);

  const weights = (med.weights || []).slice().sort((a, b) => a.date.localeCompare(b.date));
  const temps = (med.temps || []).slice().sort((a, b) => b.date.localeCompare(a.date));

  // 依 id 就地取代（修改用）
  const replaceIn = async (arrName, item) => {
    await onSave({ ...med, [arrName]: (med[arrName] || []).map((x) => (x.id === item.id ? item : x)) });
    setEditing(null);
  };
  const editBtn = (kind, item) => (
    <button className="del" title="修改" onClick={() => setEditing(editing?.item?.id === item.id ? null : { kind, item })}>✎</button>
  );

  const doImport = (type, rows) => {
    if (type === "vax")
      onSave({ ...med, vax: [...(med.vax || []), ...rows.map((r) => ({ id: uid(), name: r.name, date: r.date, cycleDays: r.cycleDays }))] });
    else if (type === "visit")
      onSave({ ...med, visits: [...rows.map((r) => ({ id: uid(), date: r.date, clinic: r.clinic, reason: r.reason, med: r.med })), ...(med.visits || [])] });
    else
      onSave({ ...med, weights: [...(med.weights || []), ...rows.map((r) => ({ id: uid(), date: r.date, kg: r.kg }))] });
    setForm(null);
  };

  return (
    <div className="health">
      <WeekSummary logs={logs} med={med} prof={prof} />
      <StoolFoodView />

      <div className="secHead">
        <h2 className="dayHead">每日狀態</h2>
        <button className="mini" onClick={() => setForm(form === "cond" ? null : "cond")}>＋ 記錄</button>
      </div>
      {form === "cond" && (
        <div className="inlineForm">
          <CondForm onSubmit={(e) => { onAddLog(e); setForm(null); }} />
        </div>
      )}

      <div className="secHead">
        <h2 className="dayHead">疫苗與驅蟲</h2>
        <button className="mini" onClick={() => setForm(form === "vax" ? null : "vax")}>＋ 新增</button>
      </div>
      {form === "vax" && <VaxForm onAdd={(v) => { onSave({ ...med, vax: [...(med.vax || []), v] }); setForm(null); }} />}
      {!vax.length && <Empty text="還沒有疫苗紀錄。" />}
      {vax.map((v) => (
        <React.Fragment key={v.id}>
          <div className={v.left < 0 ? "vax over" : v.left < 30 ? "vax soon" : "vax"}>
            <div><b>{v.name}</b><small> 上次 {v.date}</small></div>
            <div className="vaxRight">
              <span className="vaxDue">{v.due}</span>
              <span className="vaxLeft">{v.left < 0 ? `逾期 ${-v.left} 天` : `還有 ${v.left} 天`}</span>
            </div>
            {editBtn("vax", v)}
            <DelBtn onConfirm={() => onSave({ ...med, vax: med.vax.filter((x) => x.id !== v.id) })} />
          </div>
          {editing?.kind === "vax" && editing.item.id === v.id && (
            <VaxForm initial={editing.item} onAdd={(nv) => replaceIn("vax", nv)} />
          )}
        </React.Fragment>
      ))}

      <div className="secHead">
        <h2 className="dayHead">體重曲線</h2>
        <button className="mini" onClick={() => setForm(form === "weight" ? null : "weight")}>＋ 新增</button>
      </div>
      {form === "weight" && (
        <div className="inlineForm">
          <WeightForm med={med} onSave={async (w) => {
            await onSave({ ...med, weights: [...(med.weights || []), { id: uid(), ...w }] });
            setForm(null);
          }} />
        </div>
      )}
      {weights.length < 2 ? <Empty text="還沒有足夠的體重紀錄。" /> : (
        <WeightChart data={weights} goal={prof?.goalKg} />
      )}
      {weights.slice(-6).reverse().map((w) => (
        <React.Fragment key={w.id}>
          <div className="mrow">
            <b>{w.date}</b><span>{w.kg} kg</span>
            <span className="mrowSpace" />
            {editBtn("weight", w)}
            <DelBtn onConfirm={() => onSave({ ...med, weights: med.weights.filter((x) => x.id !== w.id) })} />
          </div>
          {editing?.kind === "weight" && editing.item.id === w.id && (
            <div className="inlineForm">
              <WeightForm med={med} initial={editing.item}
                onSave={(nw) => replaceIn("weights", { id: w.id, ...nw })} />
            </div>
          )}
        </React.Fragment>
      ))}

      <div className="secHead">
        <h2 className="dayHead">體溫</h2>
        <button className="mini" onClick={() => setForm(form === "temp" ? null : "temp")}>＋ 新增</button>
      </div>
      {form === "temp" && (
        <div className="inlineForm">
          <TempForm med={med} onSave={async (t) => {
            await onSave({ ...med, temps: [...(med.temps || []), { id: uid(), ...t }] });
            setForm(null);
          }} />
        </div>
      )}
      {!temps.length && <Empty text="還沒有體溫紀錄。" />}
      {temps.slice(0, 8).map((t) => (
        <React.Fragment key={t.id}>
          <div className="mrow">
            <b>{t.date}</b>
            <span className={t.c < TEMP_LO || t.c > TEMP_HI ? "tempBad" : ""}>
              {t.c}°C
            </span>
            <span className="mrowSpace" />
            {editBtn("temp", t)}
            <DelBtn onConfirm={() => onSave({ ...med, temps: med.temps.filter((x) => x.id !== t.id) })} />
          </div>
          {editing?.kind === "temp" && editing.item.id === t.id && (
            <div className="inlineForm">
              <TempForm med={med} initial={editing.item}
                onSave={(nt) => replaceIn("temps", { id: t.id, ...nt })} />
            </div>
          )}
        </React.Fragment>
      ))}

      <div className="secHead">
        <h2 className="dayHead">就診紀錄</h2>
        <button className="mini" onClick={() => setForm(form === "visit" ? null : "visit")}>＋ 新增</button>
      </div>
      {form === "visit" && <VisitForm onAdd={(v) => { onSave({ ...med, visits: [v, ...(med.visits || [])] }); setForm(null); }} />}
      {(med.visits || []).map((v) => (
        <React.Fragment key={v.id}>
          <div className="visit">
            <b>{v.date}</b> <span>{v.clinic}</span>
            <p>{v.reason}</p>
            {v.med && <p className="visitMed">用藥：{v.med}</p>}
            <span className="visitOps">
              {editBtn("visit", v)}
              <DelBtn onConfirm={() => onSave({ ...med, visits: med.visits.filter((x) => x.id !== v.id) })} />
            </span>
          </div>
          {editing?.kind === "visit" && editing.item.id === v.id && (
            <VisitForm initial={editing.item} onAdd={(nv) => replaceIn("visits", nv)} />
          )}
        </React.Fragment>
      ))}

      {/* 一次性的批次匯入放最後，日常不會用到 */}
      <div className="secHead">
        <h2 className="dayHead">病歷匯入</h2>
        <button className="mini" onClick={() => setForm(form === "import" ? null : "import")}>
          {form === "import" ? "收起" : "批次匯入"}
        </button>
      </div>
      {form === "import" && <ImportForm med={med} onImport={doImport} />}

    </div>
  );
}

/** 兩點確認的刪除鈕（健康頁各清單共用）：第一下變「確定?」，2.5 秒內再點才真的刪 */
function DelBtn({ onConfirm }) {
  const [arm, setArm] = useState(false);
  const t = useRef(null);
  useEffect(() => () => clearTimeout(t.current), []);
  const click = () => {
    if (arm) { clearTimeout(t.current); setArm(false); onConfirm(); return; }
    setArm(true);
    t.current = setTimeout(() => setArm(false), 2500);
  };
  return (
    <button className={arm ? "del confirm" : "del"} onClick={click} aria-label="刪除">
      {arm ? "確定?" : "×"}
    </button>
  );
}

function VaxForm({ onAdd, initial }) {
  const [f, setF] = useState(
    initial ? { name: initial.name, date: initial.date, cycleDays: initial.cycleDays }
            : { name: "", date: today(), cycleDays: 365 }
  );
  return (
    <div className="inlineForm">
      <Row>
        {[["八合一疫苗", 365], ["狂犬病", 365], ["體內驅蟲", 90], ["體外驅蟲", 30], ["心絲蟲預防", 30]].map(([n, c]) => (
          <button key={n} className={f.name === n ? "opt on" : "opt"} onClick={() => setF({ ...f, name: n, cycleDays: c })}>{n}</button>
        ))}
      </Row>
      <input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="項目名稱" />
      <label className="lab">施打／使用日<input className="input" type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></label>
      <label className="lab">週期（天）<input className="input" type="number" value={f.cycleDays} onChange={(e) => setF({ ...f, cycleDays: Number(e.target.value) })} /></label>
      <button className="primary" disabled={!f.name} onClick={() => onAdd({ id: initial?.id || uid(), ...f })}>
        {initial ? "儲存修改" : "加入"}
      </button>
    </div>
  );
}

function VisitForm({ onAdd, initial }) {
  const [f, setF] = useState(
    initial ? { date: initial.date, clinic: initial.clinic, reason: initial.reason, med: initial.med }
            : { date: today(), clinic: "", reason: "", med: "" }
  );
  return (
    <div className="inlineForm">
      <label className="lab">日期<input className="input" type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></label>
      <input className="input" value={f.clinic} onChange={(e) => setF({ ...f, clinic: e.target.value })} placeholder="醫院名稱" />
      <input className="input" value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder="主訴／診斷" />
      <input className="input" value={f.med} onChange={(e) => setF({ ...f, med: e.target.value })} placeholder="用藥與劑量" />
      <button className="primary" disabled={!f.reason}
        onClick={() => onAdd({ ...(initial || {}), id: initial?.id || uid(), ...f,
          ...(initial?.ts ? { ts: moveTsToDate(initial.ts, f.date) } : {}) })}>
        {initial ? "儲存修改" : "加入"}
      </button>
    </div>
  );
}

function WeightChart({ data, goal }) {
  const W = 320, H = 130, P = 26;
  const ks = data.map((d) => d.kg);
  const lo = Math.min(...ks, goal || Infinity) - 0.5;
  const hi = Math.max(...ks, goal || -Infinity) + 0.5;
  const x = (i) => P + (i / Math.max(1, data.length - 1)) * (W - P * 2);
  const y = (v) => H - P - ((v - lo) / (hi - lo)) * (H - P * 2);
  const pts = data.map((d, i) => `${x(i)},${y(d.kg)}`).join(" ");
  return (
    <div className="chart">
      <svg viewBox={`0 0 ${W} ${H}`}>
        {goal && (
          <>
            <line x1={P} x2={W - P} y1={y(goal)} y2={y(goal)} className="goalLine" />
            <text x={W - P} y={y(goal) - 5} className="goalText" textAnchor="end">目標 {goal}kg</text>
          </>
        )}
        <polyline points={pts} className="wline" />
        {data.map((d, i) => <circle key={d.id} cx={x(i)} cy={y(d.kg)} r="3.5" className="wdot" />)}
        <text x={P} y={H - 6} className="axis">{data[0].date.slice(5)}</text>
        <text x={W - P} y={H - 6} className="axis" textAnchor="end">{data[data.length - 1].date.slice(5)}</text>
      </svg>
      <p className="chartNow">目前 {data[data.length - 1].kg} kg</p>
    </div>
  );
}

/* ============ 分頁：月曆印章 ============ */
function CalendarView({ logs, extra = [], onDelete, onEdit, onOpenEdit, onCopy }) {
  const [offset, setOffset] = useState(0);
  const [sel, setSel] = useState(null); // 'YYYY-MM-DD'，點日期展開該日紀錄
  const [monthRows, setMonthRows] = useState(null); // 伺服器歸檔的當月資料；null = 用熱資料頂著
  const base = new Date();
  base.setDate(1);
  base.setMonth(base.getMonth() + offset);
  const year = base.getFullYear(), month = base.getMonth();
  const first = new Date(year, month, 1).getDay();
  const total = new Date(year, month + 1, 0).getDate();

  // 月曆改吃伺服器歸檔：不受 800 筆上限影響，再舊的月份都查得到
  useEffect(() => {
    let stop = false;
    (async () => {
      try {
        const from = new Date(year, month, 1).getTime();
        const to = new Date(year, month + 1, 1).getTime() - 1;
        const rows = await storage.history(from, to);
        if (!stop) setMonthRows(rows);
      } catch { if (!stop) setMonthRows(null); /* 離線時退回熱資料 */ }
    })();
    return () => { stop = true; };
  }, [year, month, logs]);

  // 該月每日溫濕度（Open-Meteo 歷史資料，點日期時顯示）
  const [wxDays, setWxDays] = useState(null);
  useEffect(() => {
    let stop = false;
    (async () => {
      const lastDay = new Date(year, month + 1, 0).getDate();
      const w = await storage.weatherDaily(
        `${year}-${pad2(month + 1)}-01`,
        `${year}-${pad2(month + 1)}-${pad2(lastDay)}`
      );
      if (!stop) setWxDays(w?.days || null);
    })();
    return () => { stop = true; };
  }, [year, month]);

  // 歸檔只有一般紀錄，看診（就診紀錄）另外併進來
  const source = useMemo(() => [...(monthRows ?? logs), ...extra].sort((a, b) => b.ts - a.ts),
    [monthRows, logs, extra]);
  const hotIds = useMemo(() => new Set([...logs, ...extra].map((l) => l.id)), [logs, extra]);

  const byDay = useMemo(() => {
    const m = {};
    source.forEach((l) => {
      const d = dayKey(l.ts);
      (m[d] = m[d] || new Set()).add(l.type);
    });
    return m;
  }, [source]);

  const cells = [];
  for (let i = 0; i < first; i++) cells.push(null);
  for (let d = 1; d <= total; d++) cells.push(d);

  const full = cells.filter((d) => d && (byDay[dayKey(new Date(year, month, d))]?.size || 0) >= 3).length;

  const selLogs = sel ? source.filter((l) => dayKey(l.ts) === sel) : [];

  return (
    <div className="cal">
      <div className="calHead">
        <button className="mini" onClick={() => { setOffset(offset - 1); setSel(null); }}>‹</button>
        <b>{year} 年 {month + 1} 月</b>
        <button className="mini" onClick={() => { setOffset(offset + 1); setSel(null); }} disabled={offset >= 0}>›</button>
      </div>
      <div className="calGrid">
        {["日", "一", "二", "三", "四", "五", "六"].map((w) => <span key={w} className="wd">{w}</span>)}
        {cells.map((d, i) => {
          if (!d) return <span key={i} className="cell" />;
          const key = dayKey(new Date(year, month, d));
          const n = byDay[key]?.size || 0;
          const cls = [
            "cell",
            n >= 3 ? "stamp full" : n > 0 ? "stamp part" : "",
            sel === key ? "selDay" : "",
          ].join(" ").trim();
          return (
            <button key={i} className={cls} onClick={() => setSel(sel === key ? null : key)}>
              <i>{d}</i>
            </button>
          );
        })}
      </div>
      {sel && (
        <section className="calDayList">
          <h2 className="dayHead">{sel === today() ? "今天" : sel} · {selLogs.length} 筆</h2>
          {wxDays?.[sel] && (
            <p className="calWx">
              📍 板橋 {Math.round(wxDays[sel].tmin)}–{Math.round(wxDays[sel].tmax)}°C
              {wxDays[sel].h != null ? ` ・ 濕度均 ${Math.round(wxDays[sel].h)}%` : ""}
            </p>
          )}
          {selLogs.length
            ? selLogs.map((l) => (
                <EntryRow key={l.id} l={l}
                  onDelete={hotIds.has(l.id) ? onDelete : null}
                  onEdit={hotIds.has(l.id) ? onEdit : null}
                  onOpenEdit={hotIds.has(l.id) ? onOpenEdit : null}
                  onCopy={onCopy} />
              ))
            : <p className="empty">這天沒有紀錄。</p>}
        </section>
      )}
      <p className="calFoot">
        本月 <b>{full}</b> 個實心爪印
      </p>
    </div>
  );
}

function Empty({ text }) { return <p className="empty">{text}</p>; }

function Sheet({ title, children, onClose }) {
  const panelRef = useSheetDrag(onClose);
  useEffect(() => {
    const h = (e) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onClose]);
  return (
    <div className="sheetBack" onClick={onClose}>
      <div className="sheet" ref={panelRef} onClick={(e) => e.stopPropagation()}>
        <div className="sheetHead"><b>{title}</b><button className="del" onClick={onClose}>×</button></div>
        {children}
      </div>
    </div>
  );
}

/* ============ 樣式 ============ */
const CSS = `
@import url('https://fonts.googleapis.com/css2?family=Caprasimo&family=DotGothic16&family=Figtree:wght@400;600;700&family=Noto+Sans+TC:wght@400;500;600;700&display=swap');

html, body{margin:0; padding:0; background:#171310;}

.root{
  --bg:#221c15; --out:#171310; --card:#2e261d; --raise:#3a3126; --inputbg:#221c15;
  --tx:#f5ead8; --tx2:#b8a88f; --tx3:#8f8271; --tx4:#7d715f;
  --acc:#c67139; --accHov:#d5803f; --accDn:#a85c2c; --accLt:#e5b58f;
  --sage:#7a8a5e; --sageLt:#c3d1a4; --line:rgba(245,234,216,.08); --ink:#c3d1a4;
  min-height:100vh; background:var(--out);
  font-family:'Figtree','Noto Sans TC',system-ui,sans-serif; color:var(--tx);
  display:flex; justify-content:center; -webkit-tap-highlight-color:transparent;
}
.frame{width:100%; max-width:430px; background:var(--bg); min-height:100vh;
  padding:0 22px calc(140px + env(safe-area-inset-bottom)); box-sizing:border-box; position:relative;}
.root :where(button){border:none; background:none; color:inherit; cursor:pointer; padding:0; font-family:inherit;}
.root *:focus-visible{outline:2px solid var(--acc); outline-offset:2px;}
.loading{color:var(--tx2); text-align:center; padding:60px 0; font-family:'DotGothic16',monospace;}

/* 頭部列 */
.top{padding-top:24px; display:flex; align-items:center; gap:14px;}
.avatarBtn{width:64px; height:64px; border-radius:50%; flex:none; overflow:hidden;
  box-shadow:0 0 0 3px var(--bg), 0 0 0 6px var(--sage); background:rgba(122,138,94,.25);}
.avatarImg{width:100%; height:100%; object-fit:cover; display:block;}
.avatarFallback{display:grid; place-items:center; width:100%; height:100%; padding:9px; box-sizing:border-box;}
.who{flex:1; min-width:0;}
.petName{font-family:'Caprasimo',serif; font-size:24px; color:var(--tx); letter-spacing:1px;}
.petAge{font-size:12px; color:var(--tx2); margin-top:2px;}
.pills{display:flex; flex-direction:column; gap:5px; align-items:flex-end;}
.pill{font-family:'DotGothic16',monospace; font-size:11px; padding:4px 10px; border-radius:999px; white-space:nowrap;}
.pill.day{color:var(--accLt); background:rgba(198,113,57,.18);}
.pill.streak{color:var(--sageLt); background:rgba(122,138,94,.22);}

/* 狀態卡 */
.statusCard{margin-top:16px; background:var(--card); border-radius:22px; padding:14px 16px;}
.essentials{display:flex; justify-content:space-between; text-align:center;}
.essentials>div{flex:1; display:flex; flex-direction:column; gap:3px;}
.esLabel{font-size:11px; color:var(--tx2);}
.esVal{font-size:16px; font-weight:700; color:var(--tx);}
.wxLine{margin-top:12px; padding-top:10px; border-top:1px solid var(--line);
  display:flex; align-items:center; justify-content:center; gap:6px; font-size:12.5px; color:var(--tx2);}
.wxLine.hot{color:var(--accLt); font-weight:600;}

/* 分頁列 */
.tabRow{margin-top:18px; display:flex; justify-content:space-between; align-items:baseline;}
.tabName{font-family:'Caprasimo',serif; font-size:16px; color:var(--tx);}
.tabCount{font-family:'DotGothic16',monospace; color:var(--acc);}
.tabPills{display:flex; gap:6px;}
.tabPill{white-space:nowrap; font-size:12.5px; padding:5px 10px; border-radius:999px; color:var(--tx3);}
.tabPill:hover{background:rgba(198,113,57,.18);}
.tabPill.on{font-weight:700; color:var(--bg); background:var(--acc);}
.tabPill.on:hover{background:var(--acc);}

.content{margin-top:12px; display:flex; flex-direction:column; gap:14px;}

/* 今天：時間群組列表 */
.tTime{font-family:'DotGothic16',monospace; font-size:12px; color:var(--tx3); margin:0 0 6px 4px;}
.tCard{background:var(--card); border-radius:18px; overflow:hidden;}
.lrow{display:flex; gap:11px; align-items:center; padding:11px 14px; position:relative;
  border-bottom:1px solid rgba(245,234,216,.06); cursor:pointer;
  user-select:none; -webkit-user-select:none; -webkit-touch-callout:none; touch-action:pan-y;}
.lrow *{user-select:none; -webkit-user-select:none; -webkit-touch-callout:none;}
.lrow:last-child{border-bottom:none;}
.lrow:hover{background:rgba(245,234,216,.04);}
.lrow:active{background:rgba(245,234,216,.07);}
.lrow.dragging{z-index:5; background:rgba(245,234,216,.08); box-shadow:0 6px 16px rgba(0,0,0,.35); border-radius:12px;}
.lGrip{flex:none; width:20px; text-align:center; color:var(--tx4); font-size:14px;
  cursor:grab; touch-action:none; pointer-events:auto;}
.lIcon{width:32px; height:32px; border-radius:50%; background:rgba(122,138,94,.18);
  display:grid; place-items:center; font-size:15px; flex:none; pointer-events:none;}
.lBody{flex:1; min-width:0; pointer-events:none;}
.lTitle{font-size:14.5px; font-weight:600; color:var(--tx);}
.lSub{font-size:12.5px; color:var(--tx2); margin-top:1px;}
.lBy{font-size:11.5px; color:var(--tx4); pointer-events:none;}

/* 底部快速記錄列 */
.actionBarWrap{position:fixed; bottom:0; left:50%; transform:translateX(-50%);
  width:100%; max-width:430px; padding:14px 18px calc(16px + env(safe-area-inset-bottom)); box-sizing:border-box; z-index:30;
  background:linear-gradient(180deg, rgba(34,28,21,0), #221c15 40%);}
.actionBar{background:var(--raise); border-radius:999px; padding:8px 10px;
  display:flex; justify-content:space-between; box-shadow:0 10px 28px rgba(0,0,0,.45);}
.actionBtn{display:flex; flex-direction:column; align-items:center; gap:1px;
  padding:6px 10px; border-radius:999px; transition:transform .08s;}
.actionBtn:hover{background:rgba(198,113,57,.25);}
.actionBtn:active{background:rgba(198,113,57,.4); transform:scale(.94);}
.aIcon{font-size:18px; pointer-events:none;}
.aLabel{font-size:11px; color:#d8c9ad; pointer-events:none;}

/* 語音記錄 */
.micFab{position:absolute; right:20px; top:-46px; width:52px; height:52px; border-radius:50%;
  background:var(--raise); color:var(--tx2); display:grid; place-items:center;
  border:1px solid rgba(245,234,216,.12); box-shadow:0 8px 22px rgba(0,0,0,.5);}
.micFab:active{background:#4a4033; color:var(--tx); transform:scale(.94);}
.micLive{animation:micPulse 1.1s ease-in-out infinite;}
@keyframes micPulse{0%,100%{box-shadow:0 0 0 0 rgba(198,113,57,.55)} 50%{box-shadow:0 0 0 9px rgba(198,113,57,0)}}
.voiceText{min-height:74px; resize:none; line-height:1.5;}
.qsNoteArea{resize:none; line-height:1.5; overflow-y:auto; display:block;}
.voiceErr{margin:-6px 0 12px; font-size:12px; color:#e5967a; line-height:1.5;}
.voiceBtns{display:flex; gap:8px; margin-bottom:14px;}
.voiceMini{flex:1; text-align:center; padding:9px 0; border-radius:999px;
  background:rgba(245,234,216,.08); color:var(--tx2); font-size:13px;}
.voiceMini:active{background:rgba(245,234,216,.16);}
.voiceQuote{margin:0 0 12px; font-size:13px; color:var(--tx2); line-height:1.5;}
.catGrid{display:grid; grid-template-columns:repeat(4,1fr); gap:8px; margin-bottom:12px;}
.catBtn{display:flex; flex-direction:column; align-items:center; gap:2px; padding:10px 0;
  border-radius:16px; background:rgba(245,234,216,.06);}
.catBtn:active{background:rgba(198,113,57,.35);}
.toastAct{margin-left:10px; padding:3px 10px; border-radius:999px; font-size:12px; font-weight:700;
  background:rgba(34,28,21,.25); color:var(--bg);}

/* 長壓選單 */
.menuBack{position:fixed; inset:0; background:rgba(0,0,0,.55); z-index:40; display:grid; place-items:center;
  user-select:none; -webkit-user-select:none; -webkit-touch-callout:none;}
.menuBack *{user-select:none; -webkit-user-select:none; -webkit-touch-callout:none;}
.menuCard{width:270px; background:var(--card); border-radius:22px; padding:18px; animation:popIn .16s ease-out;}
@keyframes popIn{from{opacity:0; transform:scale(.94)} to{opacity:1; transform:scale(1)}}
.menuHead{display:flex; align-items:center; gap:10px; margin-bottom:14px;}
.menuIcon{width:34px; height:34px; border-radius:50%; background:rgba(122,138,94,.18);
  display:grid; place-items:center; font-size:16px;}
.menuTitle{font-size:14px; font-weight:600; color:var(--tx);}
.menuActs{display:flex; flex-direction:column; gap:8px;}
.menuEdit{text-align:center; padding:11px 0; border-radius:999px; background:rgba(245,234,216,.08);
  color:var(--tx); font-size:13.5px; font-weight:600;}
.menuEdit:hover{background:rgba(245,234,216,.14);}
.menuDel{text-align:center; padding:11px 0; border-radius:999px; background:rgba(192,81,47,.2);
  color:#e5967a; font-size:13.5px; font-weight:600;}
.menuDel:hover{background:rgba(192,81,47,.32);}
.menuDel.confirm{background:#c0512f; color:#f5ead8; font-weight:700;}
.del.confirm{color:#e5967a; font-weight:700; font-size:12px;}
.menuCancel{text-align:center; padding:9px 0; color:var(--tx3); font-size:12.5px;}

/* 快速記錄面板 */
.qsWrap{position:fixed; inset:0; z-index:50;}
.qsBack{position:absolute; inset:0; background:rgba(0,0,0,.55);}
.qsPanel{position:absolute; left:0; right:0; margin:0 auto; bottom:0; width:100%; max-width:430px;
  box-sizing:border-box; background:var(--card); border-radius:28px 28px 0 0; padding:18px 22px calc(24px + env(safe-area-inset-bottom));
  box-shadow:0 -12px 40px rgba(0,0,0,.5); animation:sheetUp .22s ease-out; max-height:86vh; overflow-y:auto;
  overscroll-behavior:contain;}
@keyframes sheetUp{from{transform:translateY(100%)} to{transform:translateY(0)}}
.qsHandle{width:40px; height:4px; border-radius:2px; background:rgba(245,234,216,.2); margin:0 auto 16px;}
.qsHead{display:flex; align-items:center; gap:10px; margin-bottom:16px;}
.qsIcon{width:38px; height:38px; border-radius:50%; background:rgba(198,113,57,.2);
  display:grid; place-items:center; font-size:18px;}
.qsTitle{font-family:'Caprasimo',serif; font-size:19px; color:var(--tx);}
.qsNow{margin-left:auto; font-family:'DotGothic16',monospace; font-size:11px; color:var(--tx2);}
.qsField{font-size:12px; color:var(--tx2); margin-bottom:7px;}
.qsSegRow{display:flex; gap:7px; margin-bottom:15px;}
.qsSeg{white-space:nowrap; flex:1; text-align:center; padding:9px 0; border-radius:999px;
  font-size:13px; background:rgba(245,234,216,.08); color:var(--tx2);}
.qsSeg:hover{opacity:.85;}
.qsSeg.on{background:var(--sage); color:var(--bg); font-weight:700;}
.qsChipRow{display:flex; flex-wrap:wrap; gap:7px; margin-bottom:15px;}
.qsChip{white-space:nowrap; padding:7px 14px; border-radius:999px; font-size:12.5px;
  color:var(--tx2); border:1px solid rgba(245,234,216,.15);}
.qsChip:hover{opacity:.85;}
.qsChip.on{background:rgba(198,113,57,.25); color:var(--accLt); border-color:rgba(198,113,57,.5);}
.qsNote{width:100%; box-sizing:border-box; background:var(--inputbg); border:none; outline:none;
  border-radius:16px; padding:12px 14px; font-size:13.5px; color:var(--tx); margin-bottom:14px; font-family:inherit;}
.qsNote:focus{box-shadow:0 0 0 2px var(--acc);}
.qsNote::placeholder{color:var(--tx3);}
.qsTimeInput{color-scheme:dark; margin-bottom:18px; min-height:44px; line-height:20px;
  appearance:none; -webkit-appearance:none; display:block;}
.qsSave{width:100%; text-align:center; padding:13px 0; border-radius:999px;
  background:var(--acc); color:var(--bg); font-size:14px; font-weight:700;}
.qsSave:hover{background:var(--accHov);}
.qsSave:active{background:var(--accDn);}
.qsSave:disabled{opacity:.4; cursor:default;}
.qsSave:disabled:hover{background:var(--acc);}
.lCopy{flex:none; width:32px; height:32px; border-radius:50%; display:grid; place-items:center;
  font-size:15px; color:var(--sageLt); background:rgba(122,138,94,.16); margin-right:2px;}
.lCopy:active{background:rgba(122,138,94,.32);}
.mgChip{display:inline-flex; align-items:center; gap:4px; padding:6px 6px 6px 12px; border-radius:999px;
  background:rgba(245,234,216,.06); color:var(--tx2); font-size:13px;}
.mgChip.arm{background:rgba(192,81,47,.22); color:var(--tx);}
.mgX{padding:2px 7px; border-radius:999px; color:var(--tx3); font-size:12px; line-height:1.4;
  background:rgba(245,234,216,.08);}
.mgChip.arm .mgX{background:rgba(192,81,47,.5); color:#f5ead8; font-weight:700;}
.mgHint{margin-top:2px;}
.lMore{flex:none; width:32px; height:32px; border-radius:50%; display:grid; place-items:center;
  color:var(--tx3); background:rgba(245,234,216,.06); margin-left:2px;}
.lMore:active{background:rgba(245,234,216,.14); color:var(--tx);}
.ico{display:block; flex:none;}
.menuEdit,.menuDel{display:flex; align-items:center; justify-content:center; gap:7px;}
.del .ico{display:inline-block; vertical-align:middle;}

/* Toast */
.toast{max-width:calc(100vw - 32px); position:fixed; bottom:calc(96px + env(safe-area-inset-bottom)); left:50%; transform:translateX(-50%);
  background:var(--sage); color:var(--bg); font-size:13px; font-weight:700; padding:9px 18px;
  border-radius:999px; z-index:60; animation:toastIn .2s ease-out; box-shadow:0 8px 20px rgba(0,0,0,.4);}
@keyframes toastIn{from{opacity:0; transform:translate(-50%,10px)} to{opacity:1; transform:translate(-50%,0)}}
@media (prefers-reduced-motion:reduce){.qsPanel,.menuCard,.sheet,.toast{animation:none}}

/* ===== 通用表單元素（設定/健康/月曆共用） ===== */
.setup{background:var(--card); border-radius:22px; padding:22px; margin-top:40px;}
.setupTitle{font-family:'Caprasimo',serif; font-size:19px; margin:0 0 6px; color:var(--tx);}
.input{width:100%; box-sizing:border-box; background:var(--inputbg); border:1px solid rgba(245,234,216,.1);
  border-radius:14px; padding:11px 13px; font-size:14px; font-family:inherit; margin-bottom:9px;
  color:var(--tx); color-scheme:dark;}
.input:focus{outline:none; box-shadow:0 0 0 2px var(--acc);}
.input::placeholder{color:var(--tx3);}
.input[type="date"], .input[type="datetime-local"], .input[type="time"], .qsTimeInput{
  -webkit-appearance:none; appearance:none; display:block; width:100%; max-width:100%; min-width:0;
  box-sizing:border-box; min-height:44px; text-align:left;}
.input[type="date"]::-webkit-date-and-time-value,
.input[type="datetime-local"]::-webkit-date-and-time-value,
.input[type="time"]::-webkit-date-and-time-value,
.qsTimeInput::-webkit-date-and-time-value{text-align:left; margin:0;}
.lab > .input{margin-top:4px;}
.input[type="file"]{padding:8px 10px; font-size:13px; color:var(--tx2);}
.input[type="file"]::file-selector-button{border:none; border-radius:999px; background:rgba(245,234,216,.1);
  color:var(--tx); padding:7px 14px; margin-right:10px; font:inherit; font-size:13px; cursor:pointer;}
.input[type="file"]::-webkit-file-upload-button{border:none; border-radius:999px; background:rgba(245,234,216,.1);
  color:var(--tx); padding:7px 14px; margin-right:10px; font:inherit; font-size:13px; cursor:pointer;}
.primary{width:100%; background:var(--acc); color:var(--bg); border-radius:999px; padding:13px;
  font-size:14px; font-weight:700;}
.primary:hover{background:var(--accHov);}
.primary:active{background:var(--accDn);}
.primary:disabled{opacity:.4;}
.ghost{width:100%; background:rgba(245,234,216,.08); color:var(--tx2); border-radius:999px;
  padding:11px; font-size:13px; margin-top:8px;}
.lab{display:block; font-size:12px; color:var(--tx2); margin-bottom:2px;}
.formHint{font-size:12px; color:var(--tx2); margin:0 0 10px; line-height:1.6;}
.wkToggle{display:flex; align-items:center; gap:7px; padding:2px 0; text-align:left;}
.wkToggle .dayHead{margin:16px 0 8px;}
.wkCaret{color:var(--tx3); font-size:11px; transition:transform .16s ease; display:inline-block;
  margin-top:7px;}
.wkCaret.open{transform:rotate(90deg);}
.wkCard{background:var(--card); border-radius:18px; padding:6px 16px; margin-bottom:10px;}
.rgPills{display:flex; gap:6px; margin:0 0 8px;}
.rgPill{padding:5px 13px; border-radius:999px; background:rgba(245,234,216,.08); color:var(--tx2); font-size:12.5px;}
.rgPill.on{background:var(--acc); color:var(--bg); font-weight:700;}
.stSum{font-size:12.5px; color:var(--tx2); margin:0 0 10px;}
.stCard{background:var(--card); border-radius:18px; padding:12px 14px; margin-bottom:10px;}
.stTitle{font-weight:700; color:var(--tx); margin-bottom:4px; font-size:14px;}
.stRow{display:grid; grid-template-columns:minmax(0,1fr) 40px 46px 56px 34px; gap:6px; align-items:center;
  padding:7px 0; border-bottom:1px solid rgba(245,234,216,.06); font-size:13.5px;}
.stRow > span:first-child{overflow:hidden; text-overflow:ellipsis; white-space:nowrap;}
.stHead{font-size:11px; color:var(--tx3); padding-top:2px;}
.stDaysN{color:var(--tx2);}
.stZero{color:var(--tx3);}
.stDelta{display:inline-block; padding:1px 7px; border-radius:999px; font-size:11.5px; background:rgba(245,234,216,.08); color:var(--tx2);}
.stDelta.up{background:rgba(198,113,57,.25); color:var(--accLt);}
.stDelta.dn{background:rgba(122,138,94,.22); color:var(--sageLt);}
.stDia{color:var(--accLt);}
.stMore{display:block; width:100%; text-align:center; padding:9px 0 2px; color:var(--tx2); font-size:13px;}
.stEmpty{color:var(--tx3); font-size:13px; margin:8px 0;}
.stDay{padding:8px 0 10px; border-bottom:1px solid rgba(245,234,216,.06);}
.stDay:last-of-type{border-bottom:none;}
.stDayHead{display:flex; justify-content:space-between; align-items:baseline;}
.stDate{color:var(--accLt); font-weight:700;}
.stCount{color:var(--tx3); font-size:11px;}
.stStool{color:var(--tx2); font-size:12.5px;}
.stSub{color:var(--tx3); font-size:12px; margin:8px 0 3px;}
.stMeal{padding-left:10px; border-left:2px solid rgba(245,234,216,.12); margin:3px 0; font-size:13px; color:var(--tx);
  display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; cursor:pointer;}
.stMeal.open{display:block; -webkit-line-clamp:unset;}
.stMealTag{color:var(--tx3); margin-right:2px;}
.stNone{color:var(--tx3); font-size:12.5px; padding-left:10px;}
.wkRow{display:flex; gap:12px; padding:9px 0; font-size:13.5px;
  border-bottom:1px solid rgba(245,234,216,.06);}
.wkRow:last-child{border-bottom:none;}
.wkLabel{flex:none; width:40px; color:var(--tx3); font-size:12.5px; padding-top:1px;}
.wkVal{flex:1; color:var(--tx); line-height:1.6; word-break:break-word;}
.wkVal em{font-style:normal; color:var(--tx2); font-size:12.5px;}
.wkWarn{color:var(--accLt);}
.wkDays{display:flex; flex-direction:column; gap:5px;}
.wkDay{display:flex; gap:9px; align-items:baseline;}
.wkDayDate{flex:none; width:32px; color:var(--accLt); font-size:12px;
  font-family:'DotGothic16',monospace;}
.wkDayText{flex:1; line-height:1.55;}
.wkChips{display:flex; flex-wrap:wrap; gap:5px; margin-top:6px;}
.wkChip{background:rgba(245,234,216,.07); color:var(--tx2); border-radius:999px;
  padding:3px 9px; font-size:12px; white-space:nowrap;}
.wkChip b{color:var(--tx3); font-weight:600; margin-left:3px;}
.wkEmpty{color:var(--tx3); font-size:13px; margin:10px 0;}
.inlineForm{background:var(--card); border-radius:18px; padding:12px; margin-bottom:10px;}
.sheet .inlineForm{background:var(--inputbg);}
.row{display:flex; flex-wrap:wrap; gap:7px; margin-bottom:10px;}
.opt{background:rgba(245,234,216,.08); border:1px solid transparent; border-radius:999px;
  padding:9px 13px; font-size:13px; color:var(--tx2);}
.opt.on{background:var(--sage); color:var(--bg); font-weight:700;}
.opt small{color:inherit; opacity:.7; font-size:10px;}
.mini{background:rgba(198,113,57,.18); color:var(--accLt); border-radius:999px; padding:5px 12px;
  font-size:12px; font-weight:700;}
.mini:hover{background:rgba(198,113,57,.3);}
.mini:disabled{opacity:.35;}
.del{color:var(--tx3); font-size:16px; line-height:1; padding:0 4px;}
.dayHead{font-family:'DotGothic16',monospace; font-size:11px; color:var(--tx3);
  margin:16px 0 8px; letter-spacing:.04em;}
section:first-child .dayHead{margin-top:0;}
.secHead{display:flex; align-items:center; justify-content:space-between;}
.empty{font-size:13px; color:var(--tx2); text-align:center; padding:24px 14px; line-height:1.7;
  background:var(--card); border-radius:18px;}

/* 設定面板（Sheet 元件） */
.sheetBack{position:fixed; inset:0; background:rgba(0,0,0,.55); display:flex;
  align-items:flex-end; justify-content:center; z-index:50;}
.sheet{background:var(--card); width:100%; max-width:430px; border-radius:28px 28px 0 0;
  padding:16px 22px calc(24px + env(safe-area-inset-bottom)); animation:sheetUp2 .22s ease-out; max-height:88vh; overflow-y:auto;
  box-shadow:0 -12px 40px rgba(0,0,0,.5); box-sizing:border-box; overscroll-behavior:contain;}
@keyframes sheetUp2{from{transform:translateY(40px); opacity:0} to{transform:none; opacity:1}}
.sheetHead{display:flex; justify-content:space-between; align-items:center; margin-bottom:12px;
  font-family:'Caprasimo',serif; font-size:17px; color:var(--tx);}
.sheetHead .del{font-size:20px;}

/* 健康 */
.vax{display:flex; align-items:center; gap:8px; background:var(--card); border-radius:18px;
  padding:11px 12px; margin-bottom:7px; font-size:13px;}
.vax small{color:var(--tx2); font-size:11px;}
.vaxRight{margin-left:auto; text-align:right;}
.vaxDue{display:block; font-family:'DotGothic16',monospace; font-size:10px; color:var(--tx3);}
.vaxLeft{font-size:12px; font-weight:700; color:var(--tx);}
.vax.soon .vaxLeft{color:var(--accLt);}
.vax.over{background:rgba(192,81,47,.16);}
.vax.over .vaxLeft{color:#e5967a;}
.visit{background:var(--card); border-radius:18px; padding:11px 12px; margin-bottom:7px;
  font-size:13px; position:relative; color:var(--tx);}
.visitOps{position:absolute; top:8px; right:8px; display:flex; gap:2px;}
.visit p{margin:4px 0 0; color:var(--tx2);}
.visitMed{color:var(--tx3); font-size:12px;}
.mrow{display:flex; align-items:center; gap:10px; background:var(--card); border-radius:18px;
  padding:10px 12px; margin-bottom:6px; font-size:13px; color:var(--tx);}
.mrowSpace{flex:1;}
.tempBad{color:#e5967a; font-weight:700;}
.chart{background:var(--card); border-radius:18px; padding:10px;}
.chart svg{width:100%; height:auto;}
.wline{fill:none; stroke:var(--acc); stroke-width:2.5; stroke-linejoin:round;}
.wdot{fill:var(--sageLt);}
.goalLine{stroke:rgba(245,234,216,.25); stroke-width:1; stroke-dasharray:4 3;}
.goalText,.axis{font-family:'DotGothic16',monospace; font-size:8px; fill:var(--tx3);}
.chartNow{text-align:center; font-size:12px; color:var(--tx2); margin:4px 0 0;}

/* 病歷匯入 */
.importBox{resize:vertical; min-height:90px; line-height:1.6; font-size:13px;}
.importErr{font-size:12px; color:#e5967a; margin:0 0 6px; line-height:1.5;}
.importPreview{background:var(--inputbg); border-radius:14px; padding:8px 10px; margin-bottom:9px;}
.importRow{font-size:12px; padding:3px 0; border-bottom:1px dashed rgba(245,234,216,.1); color:var(--tx);}
.importRow:last-child{border-bottom:none;}
.importRow.dup{color:var(--tx4); text-decoration:line-through;}
.importRow.dup small{text-decoration:none; margin-left:4px;}

/* 月曆 */
.calHead{display:flex; align-items:center; justify-content:space-between; margin-bottom:10px;
  font-size:14px; color:var(--tx);}
.calGrid{display:grid; grid-template-columns:repeat(7,1fr); gap:4px;}
.wd{text-align:center; font-size:10px; color:var(--tx3); padding-bottom:2px;}
.cell{aspect-ratio:1; border-radius:10px; background:rgba(245,234,216,.05); display:flex;
  align-items:center; justify-content:center; font-family:'DotGothic16',monospace; font-size:9px;
  color:var(--tx4);}
.cell i{font-style:normal;}
.cell.stamp.part{background:rgba(122,138,94,.28); color:var(--sageLt);}
.cell.stamp.full{background:var(--sage); color:var(--bg); box-shadow:0 0 0 2px var(--acc) inset; font-weight:700;}
.cell.selDay{outline:2px solid var(--acc); outline-offset:1px;}
.calDayList{margin-top:12px; border-top:1px solid var(--line); padding-top:4px;}
.calWx{font-size:12px; color:var(--tx2); margin:-2px 0 8px;}
.calFoot{font-size:12px; color:var(--tx3); margin-top:12px; line-height:1.6;}

/* 月曆內紀錄列（含 ✎/×） */
.entry{display:flex; align-items:center; gap:8px; padding:9px 0;
  border-bottom:1px solid rgba(245,234,216,.06); font-size:14px;}
.entryIcon{font-size:15px;}
.entryTime{font-family:'DotGothic16',monospace; font-size:10px; color:var(--tx3); flex:none;}
.entryBody{flex:1; color:var(--tx);}
.entryBody small{color:var(--tx2);}
.entryBy{font-size:12px; background:rgba(245,234,216,.08); color:var(--tx2);
  padding:2px 8px; border-radius:999px; flex:none;}
.entryCopy{flex:none; width:26px; height:26px; border-radius:50%; display:grid; place-items:center;
  font-size:13px; color:var(--sageLt); background:rgba(122,138,94,.16);}
.entryCopy:active{background:rgba(122,138,94,.32);}

/* 頭像設定 */
.avatarPrev{width:128px; margin:4px auto 10px; background:var(--inputbg); border-radius:16px; padding:10px;}
.dogPhoto{display:block; width:100%; aspect-ratio:1; object-fit:cover; border-radius:12px;}
.dog{width:100%; height:auto; image-rendering:pixelated;}

/* 觸控裝置：輸入框字級一律 ≥16px，否則 iOS Safari 一聚焦就自動放大整頁且不會縮回 */
@media (pointer:coarse){
  .input, .input.importBox, .qsNote{font-size:16px;}
}
`;
