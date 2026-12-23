// 任務統計：完成率、逾期、本週到期。瀏覽器與 node --test 共用，不依賴 DOM。
export const STATUSES = ['尚未開始', '執行創作中', '待審核', '退回修改', '已核准'];
export const DONE = '已核准';
export const STAGES = ['1 企劃階段', '2 前期製作', '3 中期製作', '4 後期製作', '5 交片與規格'];
export const UNMAPPED = '未對應';

// ---- Make 原樣轉出的 Notion properties_value → 一般值 ----
const text = (v) =>
  Array.isArray(v) ? v.map((x) => x.plain_text ?? x.text?.content ?? x.name ?? '').join('') : v?.name ?? (typeof v === 'string' ? v : '');
const plainId = (id) => String(id || '').replaceAll('-', '');

// 職掌欄位（多選）→ { roles, all }：or、and 是連接詞；有 and 表示全部都要（只用在審核職掌）
export function splitRoles(v, canon = (x) => x) {
  const raw = Array.isArray(v) ? v.map((x) => x?.name ?? x) : v?.name ? [v.name] : String(v || '').split(/[、,，\s]+/);
  const tokens = raw.map((s) => String(s || '').trim()).filter(Boolean);
  const all = tokens.some((s) => s.toLowerCase() === 'and');
  const roles = [...new Set(tokens.filter((s) => !['and', 'or'].includes(s.toLowerCase())).map(canon))];
  return { roles, all };
}

export function normalizeTask(record, canon) {
  const p = record.properties_value || {};
  const rel = p['所屬專案'];
  const executors = splitRoles(p['執行職掌'], canon).roles;
  const rv = splitRoles(p['審核職掌'], canon);
  return {
    id: plainId(record.id),
    seq: typeof p['序號'] === 'number' ? p['序號'] : null,
    name: text(p['任務名稱']) || '（未命名任務）',
    stage: text(p['階段']) || null,
    workflow: text(p['工作流程']) || null,
    executors,
    executor: executors.join('、') || null,
    reviewers: rv.roles.length ? rv.roles : ['製片人'],
    reviewAll: rv.all,
    // 本輪已核准：系統在每次核准時寫入、送審時清空（只有待審核時有意義）
    approved: splitRoles(text(p['本輪已核准']), canon).roles,
    status: text(p['狀態']) || '尚未開始',
    due: (p['預計交付日']?.start || '').slice(0, 10) || null,
    version: text(p['版本號']) || null,
    projectId: Array.isArray(rel) && rel[0] ? plainId(rel[0].id ?? rel[0]) : null,
  };
}

// 專案：2026-11-02 起讀「多專案任務總管理」（名稱、標籤：進行中／已結案），也相容舊的專案資料庫欄位
export function normalizeProject(record) {
  const p = record.properties_value || {};
  const tags = Array.isArray(p['標籤']) ? p['標籤'].map((x) => x?.name ?? x).filter(Boolean) : [];
  return {
    id: plainId(record.id),
    name: text(p['名稱']) || text(p['專案名稱']) || '（未命名專案）',
    nature: text(p['專案性質']) || null,
    status: text(p['專案狀態']) || (tags.includes('進行中') ? '進行中' : tags[0] || null),
  };
}

// ---- 角色（roles.json）：canon 把舊寫法換成正式名稱；groupOf 查角色屬於哪一組 ----
export function makeRoles(cfg) {
  const alias = new Map();
  const group = new Map();
  for (const [g, rs] of cfg.groups) for (const r of rs) { alias.set(r, r); group.set(r, g); }
  for (const [role, names] of Object.entries(cfg.aliases || {})) for (const n of names) alias.set(n, role);
  const canon = (n) => { const s = String(n ?? '').trim(); return alias.get(s) || s; };
  return {
    cfg, canon,
    all: cfg.groups.flatMap(([, rs]) => rs),
    groups: cfg.groups.map(([g]) => g),
    groupOf: (r) => group.get(canon(r)) || UNMAPPED,
  };
}
// 任務屬於哪些組（執行職掌的每個角色各自的組）
const groupsOf = (t, rm) => [...new Set(t.executors.map(rm.groupOf).filter((g) => g !== UNMAPPED))];

// ---- 日期（台北時間） ----
export function taipeiToday(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(now);
}

function addDays(dateStr, days) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// 本週＝週一到週日
export function weekRange(today) {
  const dow = new Date(`${today}T00:00:00Z`).getUTCDay();
  const start = addDays(today, dow === 0 ? -6 : 1 - dow);
  return { start, end: addDays(start, 6) };
}

// ---- 統計 ----
const bySeq = (a, b) => (a.seq ?? 999) - (b.seq ?? 999);
const byDue = (a, b) => (a.due ?? '9999').localeCompare(b.due ?? '9999') || bySeq(a, b);

export function summarize(tasks, today, week) {
  const counts = Object.fromEntries(STATUSES.map((s) => [s, 0]));
  let overdue = 0;
  let thisWeek = 0;
  let noDue = 0;
  for (const t of tasks) {
    if (t.status in counts) counts[t.status] += 1;
    if (t.status === DONE) continue;
    if (!t.due) noDue += 1;
    else if (t.due < today) overdue += 1;
    else if (t.due <= week.end) thisWeek += 1;
  }
  const total = tasks.length;
  return { total, counts, done: counts[DONE], percent: total ? Math.round((counts[DONE] / total) * 100) : 0, overdue, thisWeek, noDue };
}

function lists(tasks, today, week) {
  const open = tasks.filter((t) => t.status !== DONE);
  return {
    returned: tasks.filter((t) => t.status === '退回修改').sort(byDue),
    pendingReview: tasks.filter((t) => t.status === '待審核').sort(byDue),
    overdue: open.filter((t) => t.due && t.due < today).sort(byDue),
    // 本週已過去的日子算逾期，所以本週清單從今天開始
    thisWeek: open.filter((t) => t.due && t.due >= today && t.due <= week.end).sort(byDue),
    later: open.filter((t) => !t.due || t.due > week.end).sort(byDue),
  };
}

function byStage(tasks, today, week) {
  return STAGES.map((stage) => {
    const inStage = tasks.filter((t) => t.stage === stage).sort(bySeq);
    return { stage, ...summarize(inStage, today, week), tasks: inStage };
  }).filter((g) => g.total > 0);
}

function byStatus(tasks) {
  return STATUSES.map((status) => ({ status, tasks: tasks.filter((t) => t.status === status).sort(byDue) })).filter(
    (g) => g.tasks.length,
  );
}

// 從進度頁的數字點進來的篩選：status:<狀態>、stage:<階段>、overdue、thisWeek
export function filterLabel(key) {
  if (!key) return '';
  const [kind, value] = key.split(':');
  return { status: value, stage: value, overdue: '已逾期', thisWeek: '本週到期' }[kind] || '';
}

export function filterTasks(tasks, key, today = taipeiToday()) {
  const [kind, value] = String(key || '').split(':');
  const week = weekRange(today);
  const open = (t) => t.status !== DONE;
  const test = {
    status: (t) => t.status === value,
    stage: (t) => t.stage === value,
    overdue: (t) => open(t) && t.due && t.due < today,
    thisWeek: (t) => open(t) && t.due && t.due >= today && t.due <= week.end,
  }[kind];
  return test ? tasks.filter(test).sort(byDue) : [];
}

// 我的工作／我的進度：執行職掌裡有我在這個專案的角色（roles，一人可以兼多個角色）的任務；
// toReview 是待審核、審核職掌裡有我的角色的任務。projectId 是 'all' 時算我參與的所有專案：rolesFor(專案) 回傳我在那個專案的角色
export function buildMine({ tasks, role, roles = role ? [role] : [], projectId, rolesFor = () => roles, today = taipeiToday() }) {
  const week = weekRange(today);
  const myRoles = (t) => (projectId === 'all' ? rolesFor(t.projectId) : t.projectId === projectId ? roles : []);
  const mine = tasks.filter((t) => t.executors.some((r) => myRoles(t).includes(r)))
    .map((t) => ({ ...t, role: t.executor }));
  const toReview = tasks.filter((t) => t.status === '待審核' && t.reviewers.some((r) => myRoles(t).includes(r)))
    .map((t) => ({ ...t, role: t.executor })).sort(byDue);
  return {
    today,
    week,
    tasks: mine,
    toReview,
    summary: summarize(mine, today, week),
    lists: lists(mine, today, week),
    stages: byStage(mine, today, week),
    statuses: byStatus(mine),
  };
}

// 團隊進度：group 是「全部」或某一組；rm 是 makeRoles 的結果，用來列出各組的列。projectId 是 'all' 時加總 projects 裡的專案
// 執行職掌有多個角色、分屬不同組時，這項任務在每一組都算一次（各組加起來會比總數多）
export function buildTeam({ tasks, rm, projectId, projects = [], group = '全部', today = taipeiToday() }) {
  const week = weekRange(today);
  const inScope = projectId === 'all' ? (t) => projects.includes(t.projectId) : (t) => t.projectId === projectId;
  const scoped = tasks.filter(inScope).map((t) => ({ ...t, role: t.executor, groups: groupsOf(t, rm) }));
  const shown = group === '全部' ? scoped : scoped.filter((t) => t.groups.includes(group));
  const roleRows = [...rm.groups, UNMAPPED]
    .map((g) => ({ role: g, ...summarize(scoped.filter((t) => (g === UNMAPPED ? !t.groups.length : t.groups.includes(g))), today, week) }))
    .filter((row) => row.total > 0);
  return {
    today,
    week,
    group,
    tasks: shown,
    summary: summarize(shown, today, week),
    lists: lists(shown, today, week),
    stages: byStage(shown, today, week),
    statuses: byStatus(shown),
    roles: roleRows,
    unmapped: scoped.filter((t) => !t.groups.length).sort(bySeq),
  };
}
