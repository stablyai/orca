/**
 * 看板投影（纯函数，无 React）：FleetSnapshot → { lanes, counts, concurrency, visibleCount }。
 * - 分组按 shared/fleet-core.mjs 的 laneForStatus（failed 也落 done lane，与模拟稿一致）；
 * - filter chips 是多选 lane（空数组 = 不过滤），搜索匹配标题/分支/worktree，不区分大小写；
 * - counts 是未过滤的每 lane 总数（工具栏 chips 显示），lane.cards 是过滤后的可见卡。
 * 状态契约见 shared/fleet-protocol.mjs（TaskView / FleetSnapshot）；改契约三处同步。
 *
 * F-106 拆单的呈现层也在这里（依赖徽标 + 抽屉依赖区的数据口径，纯函数便于单测）：
 * - observer 现在把 store 行的 depends_on 投影成 TaskView.dependsOn（见 worker/observer/observer.mjs 的
 *   taskDependsOn），所以 dependencyIdsOf **字段在就只认字段**；只有字段缺省（老库 / 替身快照）才回退到
 *   时间线 kind='dependency' 事件的 text 里抠 `T-<n>`（task-actions 落库时写的就是「依赖 T-1、T-3」这句话，
 *   observer 的 eventViewText 对 payload.text 原样透传，不会丢 id）；
 * - 满足判定复用 shared/fleet-core.mjs 的 dependencyGate（与 store 认领门控同一口径，
 *   只有 done 算满足，快照里查不到的上游按 missing 阻塞）——看板显示的红/绿和调度器
 *   会不会认领必须一致，否则用户看到「依赖满足」却不见任务启动。
 */
import {
  SLOT_STATUSES,
  BOARD_LANES,
  laneForStatus,
  dependencyGate,
  normalizeDependsOn
} from '../shared/fleet-core.mjs'

/** lane 展示名（与 mockups/fleet-board.html 一致）。 */
export const LANE_TITLES = {
  needs_you: '需要你',
  running: '运行中',
  review: '待审',
  queued: '排队',
  done: '完成'
}

/** 任务状态展示名（卡片状态 pill 与「失败」badge 用）。 */
export const STATUS_LABELS = {
  pending_approval: '待确认',
  queued: '排队',
  running: '运行中',
  wait_review: '待审',
  done: '完成',
  failed: '失败',
  paused: '已暂停'
}

/** 默认过滤：全部 lane 可见、无搜索词。 */
export const EMPTY_FILTER = { lanes: [], query: '' }

const lower = (value) => (typeof value === 'string' ? value.toLowerCase() : '')

/** 搜索词命中标题 / 分支 / worktree（不区分大小写；空词恒命中）。 */
export function matchesQuery(card, query) {
  const needle = lower(query).trim()
  if (needle === '') {return true}
  return (
    lower(card.title).includes(needle) ||
    lower(card.branch).includes(needle) ||
    lower(card.worktreeName).includes(needle)
  )
}

/**
 * 应用过滤：lane 多选（空 = 全部）+ 搜索。返回过滤后的卡（保持入参顺序）。
 * @param {Array} cards @param {{ lanes?: string[], query?: string }} [filter]
 */
export function filterCards(cards, filter = EMPTY_FILTER) {
  const lanes = Array.isArray(filter?.lanes) ? filter.lanes : []
  const query = typeof filter?.query === 'string' ? filter.query : ''
  return cards.filter(
    (card) => (lanes.length === 0 || lanes.includes(card.lane)) && matchesQuery(card, query)
  )
}

/**
 * snapshot → 看板投影。lane 顺序固定为 BOARD_LANES；lane 内按 updatedAt 新→旧（同刻按 id）。
 * @param {{ revision?: number, tasks?: Array, projects?: Array, globalCap?: number }} snapshot
 * @param {{ lanes?: string[], query?: string }} [filter]
 * @returns {{ lanes: Array<{ id: string, title: string, total: number, cards: Array }>,
 *             counts: Record<string, number>, concurrency: { used: number, cap: number },
 *             capSource: 'global'|'projects', visibleCount: number, revision: number,
 *             starvation: string }}
 */
export function projectBoard(snapshot, filter = EMPTY_FILTER) {
  const tasks = Array.isArray(snapshot?.tasks) ? snapshot.tasks : []
  const grouped = new Map(BOARD_LANES.map((id) => [id, []]))
  for (const task of tasks) {
    const lane = laneForStatus(task.status)
    const bucket = grouped.get(lane)
    if (bucket) {
      bucket.push({ ...task, lane })
    }
  }
  const lanes = BOARD_LANES.map((id) => {
    const cards = grouped
      .get(id)
      .slice()
      .sort(
        (a, b) =>
          String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')) ||
          String(a.id).localeCompare(String(b.id))
      )
    return { id, title: LANE_TITLES[id], total: cards.length, cards: filterCards(cards, filter) }
  })
  const counts = { all: tasks.length }
  for (const lane of lanes) {
    counts[lane.id] = lane.total
  }
  // 并发占用口径与调度器名额一致：running+wait_review（queued 是待派发，不占名额）。
  const used = tasks.filter((task) => SLOT_STATUSES.includes(task.status)).length
  const projectLimit = (Array.isArray(snapshot?.projects) ? snapshot.projects : []).reduce(
    (sum, project) => sum + (typeof project?.limit === 'number' ? project.limit : 0),
    0
  )
  // 全局并发上限（snapshot.globalCap，即调度器 globalLimit，默认 8）：仅有限正数参与，
  // 名额取与 Σ项目 limit 的较小者；缺省/非法（0、负数、非有限数、非数值）退回 Σ项目 limit。
  const globalCap = snapshot?.globalCap
  const globalCapValid =
    typeof globalCap === 'number' && Number.isFinite(globalCap) && globalCap > 0
  const cap = globalCapValid ? Math.min(globalCap, projectLimit) : projectLimit
  return {
    lanes,
    counts,
    concurrency: { used, cap },
    // 名额来源：仅当全局上限真正压低名额（< Σ项目 limit）才标 'global'，
    // board 的 meter title 据此注明「受全局上限约束」，避免 Σlimit 更小时误导。
    capSource: globalCapValid && globalCap < projectLimit ? 'global' : 'projects',
    visibleCount: lanes.reduce((sum, lane) => sum + lane.cards.length, 0),
    revision: snapshot?.revision ?? 0,
    // D8：snapshot.starvation 可能缺省/空数组，缺省时排队区不摆副标题。
    starvation: starvationSubtitle(snapshot?.starvation)
  }
}

// ── D8 队列饥饿（snapshot.starvation）呈现 ─────────────────────────────────

/** 副标题最多点名几个占槽任务，其余用「等 N 条」收口（避免一行挤爆排队区）。 */
export const STARVATION_HOLDER_LIMIT = 3

/**
 * ageSec → 「X 小时」/「Y 分钟」（D8 副标题的「最长 …」用）。
 * 非法/负数按 0 处理，与调度器 ageSeconds 的夹 0 口径一致。
 * @param {unknown} ageSec
 * @returns {string}
 */
export function formatStarvationAge(ageSec) {
  const sec = typeof ageSec === 'number' && Number.isFinite(ageSec) && ageSec > 0 ? ageSec : 0
  if (sec >= 3600) {
    return `${Math.floor(sec / 3600)} 小时`
  }
  return `${Math.floor(sec / 60)} 分钟`
}

/**
 * 一条 starvation → 排队区副标题：
 * 「被 3 条待评审挡住：T-8 / T-9 / T-11（最长 9 小时）」。
 * holders 是占满项目名额的任务（scheduler.computeStarvation 的输出），超过 3 条只列前 3 条。
 * 没有有效 holders 时返回空串（不显示空话）。
 * @param {{ holders?: Array<{ taskId?: unknown, ageSec?: unknown }> }|null|undefined} [entry]
 * @returns {string}
 */
export function starvationLine(entry) {
  const holders = (Array.isArray(entry?.holders) ? entry.holders : []).filter(
    (holder) => holder && typeof holder.taskId === 'string' && holder.taskId !== ''
  )
  if (holders.length === 0) {
    return ''
  }
  const shown = holders.slice(0, STARVATION_HOLDER_LIMIT).map((holder) => holder.taskId)
  const rest = holders.length - shown.length
  const ids = rest > 0 ? `${shown.join(' / ')} 等 ${rest} 条` : shown.join(' / ')
  const ages = holders
    .map((holder) => holder.ageSec)
    .filter((age) => typeof age === 'number' && Number.isFinite(age))
  const oldest = ages.length > 0 ? Math.max(...ages) : null
  const ageText = oldest === null ? '' : `（最长 ${formatStarvationAge(oldest)}）`
  return `被 ${holders.length} 条待评审挡住：${ids}${ageText}`
}

/**
 * snapshot.starvation（可缺省/空数组）→ 排队区副标题文本；多项目饥饿用「；」连接。
 * @param {unknown} starvation
 * @returns {string}
 */
export function starvationSubtitle(starvation) {
  const entries = Array.isArray(starvation) ? starvation : []
  return entries
    .map((entry) => starvationLine(entry))
    .filter((line) => line !== '')
    .join('；')
}

// ── D47 failed 分类（读侧映射的显示层半边；D6 终止原因的推广）─────────────────

/**
 * 与 worker/observer/observer.mjs 的 FAIL_CLASS_BY_REASON 是**刻意的双份实现**（editor frame 不能
 * import worker 模块，shared/ 契约又不许动），改表必须两边一起改，对拍由 board.test.tsx 钉死。
 *
 * 状态列只有一个 `failed`，看板于是把「人做的决定」和「真出事了」混成同一种红（真机 46 条里
 * 约一半是人工判定）。这里按末次 transition 的 reason 把它们分开：
 * - `human_decision`：人干的（派发前驳回、验收驳回、人工取消）——**不是故障，所以不给红色**；
 * - `dispatch_failure`：调度/派发侧故障，任务根本没跑起来；
 * - `runtime_failure`：跑起来之后挂的（agent 报错、超时）；
 * - `unclassified`：表外 reason 的显式兜底。**既不默默算人工也不默默算故障**，
 *   徽标直接写「原因未登记」——将来新增 reason 时这会立刻在屏幕上暴露，而不是静默并成一类。
 *
 * `rejected` 与 `review_rejected` 同族不同义（D56 改判结论：前者从没跑起来、后者跑完被打回），
 * 分类可以同类、**文案必须分开**，所以 reason 标签表比分类细一层。
 */
export const FAIL_CLASSES = Object.freeze([
  'human_decision',
  'dispatch_failure',
  'runtime_failure',
  'unclassified'
])

/** @type {Record<string, 'human_decision'|'dispatch_failure'|'runtime_failure'|'unclassified'>} */
export const FAIL_CLASS_BY_REASON = Object.freeze({
  rejected: 'human_decision',
  review_rejected: 'human_decision',
  cancelled_by_user: 'human_decision',
  launch_failed: 'dispatch_failure',
  dispatch_failed: 'dispatch_failure',
  launch_lost: 'dispatch_failure',
  agent_error: 'runtime_failure',
  timeout: 'runtime_failure',
  timeout_final: 'runtime_failure'
})

/** 分类 → 徽标兜底文案（reason 没进标签表时用它）+ 色调轴。 */
export const FAIL_CLASS_META = Object.freeze({
  human_decision: { label: '人工判定', tone: 'human' },
  dispatch_failure: { label: '派发故障', tone: 'system' },
  runtime_failure: { label: '运行期故障', tone: 'system' },
  unclassified: { label: '原因未登记', tone: 'system' }
})

/**
 * 终止原因标签：D6 只有三条、且 rejected/review_rejected 糊成同一个「人工驳回」，
 * D47 按 reason 家族补齐并**拆开那两条**——看板上一眼要能看出是「没跑起来被驳回」还是「跑完被打回」。
 */
export const TERMINATION_REASON_LABELS = {
  rejected: '派发前驳回',
  review_rejected: '验收驳回',
  cancelled_by_user: '人工取消',
  launch_failed: '启动失败',
  dispatch_failed: '派发失败',
  launch_lost: '启动丢失',
  agent_error: 'agent 异常',
  timeout: '超时挂起',
  timeout_final: '超时终止'
}

/** reason → 闭集分类；空串与表外一律 'unclassified'（与 observer 同判据）。 */
export function failClassOf(reason) {
  const key = typeof reason === 'string' ? reason.trim() : ''
  const mapped = key === '' ? undefined : FAIL_CLASS_BY_REASON[key]
  return typeof mapped === 'string' ? mapped : 'unclassified'
}

/** 分类 + 原文 reason → 徽标视图。tone='human' 是唯一退出红色的轴。 */
function failView(failClass, reason, actor) {
  const meta = FAIL_CLASS_META[failClass] ?? FAIL_CLASS_META.unclassified
  return {
    class: failClass,
    reason,
    actor,
    label: TERMINATION_REASON_LABELS[reason] ?? meta.label,
    tone: meta.tone
  }
}

/** 一个字符串是否是**已登记的原因令牌**（transition 的 text 通常是 `from → to`，不是原因）。 */
function knownReasonToken(value) {
  const token = typeof value === 'string' ? value.trim() : ''
  return token !== '' && Object.hasOwn(TERMINATION_REASON_LABELS, token) ? token : ''
}

/** 读不出原因时的视图：红 + 泛化「失败」，与 D47 之前逐字一致（不猜是哪一类）。 */
const NO_REASON_EVIDENCE = Object.freeze({
  class: null,
  reason: '',
  actor: '',
  label: STATUS_LABELS.failed,
  tone: 'system'
})

/**
 * failed 行的分类视图。**优先用 worker 投影好的 failClass/failReason**（TaskView 三字段，
 * 真值来自 events 的 transition payload），字段缺省（老快照 / worker 未升级）才自己从
 * 时间线 / lastEvent 兜一遍——兜不出来就是 class=null，照旧红 + 泛化「失败」，不猜。
 * @param {{ status?: string, failClass?: unknown, failReason?: unknown, failActor?: unknown,
 *           events?: Array<{ kind?: unknown, reason?: unknown, actor?: unknown, text?: unknown }>|null,
 *           lastEvent?: unknown }|null|undefined} [task]
 * @returns {{ class: string|null, reason: string, actor: string, label: string, tone: 'human'|'system' }|null}
 */
export function taskFailureView(task) {
  if (task?.status !== 'failed') {return null}
  const projected = typeof task.failClass === 'string' ? task.failClass.trim() : ''
  if (FAIL_CLASSES.includes(projected)) {
    const reason = typeof task.failReason === 'string' ? task.failReason.trim() : ''
    const actor = typeof task.failActor === 'string' ? task.failActor.trim() : ''
    return failView(projected, reason, actor)
  }
  const events = Array.isArray(task.events) ? task.events : []
  const transition = events.find((event) => event?.kind === 'transition') ?? null
  const reason =
    typeof transition?.reason === 'string' && transition.reason.trim() !== ''
      ? transition.reason.trim()
      : knownReasonToken(transition?.text)
  const actor = typeof transition?.actor === 'string' ? transition.actor.trim() : ''
  if (transition === null) {
    // 时间线整体缺省时才看 lastEvent：observer 对 rejected 会给出同名摘要（D6 既有口径）。
    const fromText = knownReasonToken(task.lastEvent)
    return fromText === '' ? NO_REASON_EVIDENCE : failView(failClassOf(fromText), fromText, '')
  }
  // transition 在、但读不出原因（真机 TaskEventView 只有 {kind,text,at}，text 是 `from → to`）：
  // 按「没有原因证据」处理——红 + 泛化「失败」，绝不拿 from→to 去猜是哪一类。
  return reason === '' ? NO_REASON_EVIDENCE : failView(failClassOf(reason), reason, actor)
}

/**
 * 从一条事件（TaskView.events 元素）解析终止原因。
 * @param {{ reason?: unknown, actor?: unknown, text?: unknown }|null|undefined} [event]
 * @returns {{ reason: string, actor: string, label: string }|null}
 */
export function eventReasonInfo(event) {
  const structured = typeof event?.reason === 'string' ? event.reason.trim() : ''
  const text = typeof event?.text === 'string' ? event.text.trim() : ''
  const reason = structured !== '' ? structured : text
  const label =
    TERMINATION_REASON_LABELS[/** @type {keyof typeof TERMINATION_REASON_LABELS} */ (reason)]
  if (label === undefined) {
    return null
  }
  const actor = typeof event?.actor === 'string' ? event.actor.trim() : ''
  return { reason, actor, label }
}

/**
 * 任务的终止原因（只认**最新一条 transition**，避免拿更早的旧原因给当前失败贴错标签）。
 * 时间线缺省时退回 lastEvent（observer 对 rejected 会给出同名摘要）。
 * @param {{ events?: Array<{ kind?: unknown, reason?: unknown, actor?: unknown, text?: unknown }>|null,
 *           lastEvent?: unknown }|null|undefined} [task]
 * @returns {{ reason: string, actor: string, label: string }|null}
 */
export function taskTerminationReason(task) {
  const events = Array.isArray(task?.events) ? task.events : []
  const transition = events.find((event) => event?.kind === 'transition')
  if (transition !== undefined) {
    return eventReasonInfo(transition)
  }
  return eventReasonInfo({ text: task?.lastEvent })
}

/** 卡片脚注的短时长（720000 → "12m"，3600000 → "1h"，不足 1 分钟 → "42s"）。 */
export function formatElapsed(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) {return '—'}
  const totalSec = Math.floor(ms / 1000)
  if (totalSec < 60) {return `${totalSec}s`}
  const totalMin = Math.floor(totalSec / 60)
  if (totalMin < 60) {return `${totalMin}m`}
  const hours = Math.floor(totalMin / 60)
  const rest = totalMin % 60
  return rest === 0 ? `${hours}h` : `${hours}h ${String(rest).padStart(2, '0')}m`
}

/** 详情抽屉统计格的长时长（1102000 → "18:22"，超 1 小时 → "1:05:00"）。 */
export function formatDuration(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) {return '—'}
  const totalSec = Math.floor(ms / 1000)
  const hours = Math.floor(totalSec / 3600)
  const minutes = Math.floor((totalSec % 3600) / 60)
  const seconds = totalSec % 60
  const mm = String(minutes).padStart(2, '0')
  const ss = String(seconds).padStart(2, '0')
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`
}

// ── F-106 拆单呈现（依赖徽标 / 抽屉依赖区 / 父任务行）────────────────────────

/** 依赖 id 的兜底提取源：时间线文本里的 `T-<n>`（与 store 的展示 id 生成规则同源）。 */
const DEP_ID_PATTERN = /T-\d+/g

/**
 * 快照任务列表 → `Map<taskId, status>`。依赖是否满足要看**上游**的当前状态，
 * 上游可能根本不在这张卡的数据里，所以必须在 render 级别从 snapshot.tasks 全量建索引
 * （协议里 tasks 是全量，前端不做二次请求）。
 * @param {Array} tasks
 * @returns {Map<string, string>}
 */
export function statusIndexById(tasks) {
  /** @type {Map<string, string>} */
  const index = new Map()
  for (const task of Array.isArray(tasks) ? tasks : []) {
    if (!task || typeof task.id !== 'string' || task.id === '') {continue}
    if (typeof task.status !== 'string') {continue}
    index.set(task.id, task.status)
  }
  return index
}

/**
 * 一条任务的依赖 id 列表，按声明顺序去重。来源有先后，**字段在就只认字段**：
 * 1. `task.dependsOn`（observer 从 store 行投影，权威）：只要该字段存在（哪怕是空数组），
 *    就以它为准——空数组表示「这条任务没有依赖」，不再回退猜事件文本；
 * 2. 仅当字段缺省（老库 / 替身快照没这一列）时，才从时间线 `kind === 'dependency'` 事件的 text 里抠
 *    `T-<n>`（task-actions 拆单时落的「依赖 T-1、T-3」），保证旧快照仍可用。
 * 自引用（脏数据）在这层就剔掉：自己等自己永远不满足，显示出来只会误导。
 * @param {{ id?: string, dependsOn?: unknown, events?: Array<{ kind?: unknown, text?: unknown }>|null }} [task]
 * @returns {string[]}
 */
export function dependencyIdsOf(task) {
  const selfId = typeof task?.id === 'string' ? task.id : ''
  if (task?.dependsOn !== undefined && task?.dependsOn !== null) {
    return normalizeDependsOn(task.dependsOn).filter((id) => id !== selfId)
  }
  /** @type {string[]} */
  const ids = []
  const events = Array.isArray(task?.events) ? task.events : []
  for (const event of events) {
    if (!event || event.kind !== 'dependency') {continue}
    const text = typeof event.text === 'string' ? event.text : ''
    for (const match of text.match(DEP_ID_PATTERN) ?? []) {
      if (match === selfId || ids.includes(match)) {continue}
      ids.push(match)
    }
  }
  return ids
}

/**
 * 依赖视图：徽标文案 + 抽屉依赖区逐行数据。门控口径与 store.claimNextQueued 完全一致
 * （dependencyGate：只有 done 满足；快照里查不到的上游 status='missing' 也算未满足）。
 * 徽标规则：无依赖 → 空串（不摆徽标）；全满足 → `依赖 n`；有未满足 → `依赖 满足数/n`，
 * 前端一眼能看出「这条卡在等谁」。
 * @param {{ id?: string, dependsOn?: unknown, events?: Array<{ kind?: unknown, text?: unknown }>|null }} [task]
 * @param {Map<string, string>} [statusById] statusIndexById(snapshot.tasks) 的结果
 * @returns {{ ids: string[], total: number, satisfied: number, blocked: Array<{ id: string, status: string }>,
 *             ok: boolean, rows: Array<{ id: string, status: string|null, label: string, satisfied: boolean }>,
 *             badge: string }}
 */
export function dependencyView(task, statusById) {
  const ids = dependencyIdsOf(task)
  const statusOf = (id) => (statusById instanceof Map ? statusById.get(id) : undefined) ?? null
  const gate = dependencyGate(ids, statusOf)
  /** @type {Set<string>} */
  const blockedIds = new Set(gate.blocked.map((entry) => entry.id))
  const rows = ids.map((id) => {
    const status = statusOf(id)
    return {
      id,
      status,
      label: STATUS_LABELS[status] ?? status ?? '不在快照',
      satisfied: !blockedIds.has(id)
    }
  })
  const satisfied = ids.length - blockedIds.size
  return {
    ids,
    total: ids.length,
    satisfied,
    blocked: gate.blocked,
    ok: gate.ok,
    rows,
    badge:
      ids.length === 0 ? '' : gate.ok ? `依赖 ${ids.length}` : `依赖 ${satisfied}/${ids.length}`
  }
}

/**
 * 父任务行（血缘，不参与门控：parentTaskId 只说明「从谁拆出来」，不等于「等谁」）。
 * F-701 起 observer 会投影这一列；字段缺省（老库没这列）同样返回 null（抽屉不摆这一段）。
 * @param {{ id?: string, parentTaskId?: unknown }} [task]
 * @param {Map<string, string>} [statusById]
 * @returns {{ id: string, status: string|null, label: string }|null}
 */
export function parentTaskView(task, statusById) {
  const raw = task?.parentTaskId
  const id = typeof raw === 'string' ? raw.trim() : ''
  if (id === '' || id === task?.id) {return null}
  const status = (statusById instanceof Map ? statusById.get(id) : undefined) ?? null
  return { id, status, label: STATUS_LABELS[status] ?? status ?? '不在快照' }
}

// ── F-702 / F-703 项目树投影（Project → Task → SubTask）─────────────────────────
//
// 泳道是**状态视角**（这条卡现在在流程哪一格），树是**项目视角**（这条卡是谁的活、从谁拆出来）。
// 两视图共用同一份 filter（lanes + query 两边都认，projectId 只在树侧生效——projectBoard 的
// 泳道/计数/名额口径按硬约束一字不动，板面在 lane 侧另做项目收口）。
//
// 树全部从现有 snapshot 字段派生（projects[].id/name + tasks[].projectId/parentTaskId/dependsOn），
// **不新增任何请求面**。层级只到 SubTask：Run / AgentSession 两层不在本单（S5 走 fleet.why）。

/** 「全部项目」哨兵：filter.projectId 取它（或缺省 / 空白 / 非串）时不参与过滤。 */
export const ALL_PROJECTS = ''

/** projectId 缺省 / 空串时的归属桶。合成节点也要出，否则这批卡在看板上直接蒸发。 */
export const NO_PROJECT_ID = '__no_project__'

/** 合成桶的显示名：真项目查不到时用 projectId 兜底，无项目桶给一句人话。 */
function syntheticName(id) {
  return id === NO_PROJECT_ID ? '未归项目' : id
}

/**
 * 节点血缘闭集。每一格都是一条边界处理，不是一句文案：
 * - `root` 父列在、值为 null（S1 口径：**确认**无父）；
 * - `unknown` 父列缺省（老库没这列）或值不可用——**不许**冒充确认过的根；
 * - `orphan` 声称的父不在快照里（已回收 / 已删）→ 按孤儿挂项目根，卡不丢；
 * - `self` parentTaskId 指向自己 → 断边按根处理；
 * - `cycle` 成环 → 只断构成环的那条边，环内其余节点照常成链；
 * - `cross` 父在别的项目 → 子留在自己项目的根（挪卡会让两个项目的计数对不上）；
 * - `child` 正常嵌在父下。
 */
export const LINEAGE = Object.freeze({
  root: 'root',
  child: 'child',
  orphan: 'orphan',
  self: 'self',
  cycle: 'cycle',
  cross: 'cross',
  unknown: 'unknown'
})

/** 断边 / 血缘存疑的台账 kind（root / child 是正常态，不进台账）。 */
const ANOMALY_KINDS = [LINEAGE.orphan, LINEAGE.self, LINEAGE.cycle, LINEAGE.cross, LINEAGE.unknown]

/** 血缘徽标文案：脏数据必须**自己说破**，不能让用户把「不知道有没有父」读成「没有父」。 */
export function lineageNote(lineage, claimed) {
  const who = typeof claimed === 'string' && claimed !== '' ? claimed : '—'
  if (lineage === LINEAGE.orphan) {return `父 ${who} 不在快照（已回收 / 已删），按项目根呈现`}
  if (lineage === LINEAGE.self) {return '自引用：parentTaskId 指向自己，已断边'}
  if (lineage === LINEAGE.cycle) {return `成环：已断开这条父边（声称的父 ${who}）`}
  if (lineage === LINEAGE.cross) {return `父 ${who} 在别的项目，按项目根呈现`}
  if (lineage === LINEAGE.unknown) {return 'parentTaskId 列缺省：血缘未投影，不能当成确认的根'}
  if (lineage === LINEAGE.child) {return ''}
  return '已确认无父'
}

/** 树视图的折叠缺省（项目、任务都不折）。 */
export const EMPTY_COLLAPSE = Object.freeze({ projects: [], tasks: [] })

/** 同层排序与泳道卡一致：updatedAt 新→旧，同刻按 id 升序。 */
function compareSiblings(a, b) {
  return (
    String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')) ||
    String(a.id).localeCompare(String(b.id))
  )
}

/** projectId → 归属桶 id（空串 / 非串 / 缺省都落合成桶）。 */
export function projectBucketOf(task) {
  const id = typeof task?.projectId === 'string' ? task.projectId.trim() : ''
  return id === '' ? NO_PROJECT_ID : id
}

/**
 * TaskView 上 parentTaskId 这一列**在不在**。null 算在（S1 的「确认无父」就是写 null），
 * 显式 undefined 与字段缺省同样算不在——老库里没这一列，谁也不能替它宣称「没有父」。
 * @param {unknown} task
 * @returns {boolean}
 */
export function hasParentColumn(task) {
  return task !== null && typeof task === 'object' && task.parentTaskId !== undefined
}

/** 项目维度过滤（lanes / query 之外的第三维，只在树侧与树行判定里生效）。 */
export function matchesProjectFilter(task, filter) {
  const wanted = typeof filter?.projectId === 'string' ? filter.projectId.trim() : ''
  if (wanted === '' || wanted === ALL_PROJECTS) {return true}
  return projectBucketOf(task) === wanted
}

/**
 * snapshot → 项目树投影（纯函数，无 DOM）。
 *
 * 计数口径与 projectBoard 同一条线：**counts 全量、筛选只影响 visibleCount**。折叠是呈现，
 * 连 visibleCount 都不影响（见 treeRows）。dependsOn 在这里只画边不门控——门控在调度器，
 * 看板把「在等谁」显示出来就够了，替调度器藏卡会让红绿两边对不上账。
 *
 * @param {{ revision?: number, tasks?: Array, projects?: Array }} snapshot
 * @param {{ lanes?: string[], query?: string, projectId?: string }} [filter]
 * @returns {{ view: 'tree', projects: Array, projectOptions: Array, nodesById: Map,
 *             edges: Array, anomalies: Array, counts: Record<string, unknown>,
 *             nodeCount: number, visibleCount: number, contextCount: number,
 *             selectedProjectId: string, revision: number }}
 */
export function projectTree(snapshot, filter = EMPTY_FILTER) {
  const rawTasks = Array.isArray(snapshot?.tasks) ? snapshot.tasks : []
  const declaredProjects = Array.isArray(snapshot?.projects) ? snapshot.projects : []
  const tasks = rawTasks.filter((entry) => entry !== null && typeof entry === 'object')
  const statusById = statusIndexById(tasks)
  const selectedProjectId =
    typeof filter?.projectId === 'string' ? filter.projectId.trim() : ALL_PROJECTS

  /** 可被 parentTaskId 引用的任务（空 id / 重复 id 只认第一条，后面的当独立根处理）。 */
  const taskById = new Map()
  for (const entry of tasks) {
    if (typeof entry.id !== 'string' || entry.id === '' || taskById.has(entry.id)) {continue}
    taskById.set(entry.id, entry)
  }

  /** 1) 每条声明的父边先判归属：脏数据在这一格就落到 LINEAGE 上，不留到渲染期再猜。 */
  const nodes = tasks.map((entry) => {
    const bucket = projectBucketOf(entry)
    const selfId = typeof entry.id === 'string' ? entry.id : ''
    const claimed = typeof entry.parentTaskId === 'string' ? entry.parentTaskId.trim() : ''
    let lineage
    if (!hasParentColumn(entry) || entry.parentTaskId === null) {
      lineage = hasParentColumn(entry) ? LINEAGE.root : LINEAGE.unknown
    } else if (claimed === '') {
      lineage = LINEAGE.unknown
    } else if (claimed === selfId) {
      lineage = LINEAGE.self
    } else if (!taskById.has(claimed)) {
      lineage = LINEAGE.orphan
    } else if (projectBucketOf(taskById.get(claimed)) !== bucket) {
      lineage = LINEAGE.cross
    } else {
      lineage = 'pending'
    }
    return {
      ...entry,
      projectId: bucket,
      lane: laneForStatus(entry.status),
      claimedParentId: claimed === '' ? null : claimed,
      // parentTaskId 到这一步重写成**实际成边的父**（断边 / 孤儿为 null），声称的父另存 claimedParentId。
      parentTaskId: null,
      lineage,
      depth: 0,
      children: [],
      matched: false,
      visible: false,
      context: false,
      dep: dependencyView(entry, statusById)
    }
  })

  /** 2) 成环检测：每点至多一条父边（函数式图），迭代走链，绝不递归——环只断「重新进入路径」的那条边。 */
  const candidates = new Map()
  for (const node of nodes) {
    if (node.lineage !== 'pending') {continue}
    if (typeof node.id !== 'string' || node.id === '' || candidates.has(node.id)) {continue}
    candidates.set(node.id, node.claimedParentId)
  }
  const cut = new Set()
  const settled = new Set()
  // 遍历顺序按 id 排定：同一份脏数据无论快照怎么排都断在同一条边上，板面不会每推一次跳一下。
  for (const start of Array.from(candidates.keys()).sort((a, b) => a.localeCompare(b))) {
    if (settled.has(start)) {continue}
    const path = []
    const onPath = new Set()
    let cursor = start
    while (candidates.has(cursor) && !settled.has(cursor)) {
      if (onPath.has(cursor)) {
        cut.add(cursor)
        break
      }
      onPath.add(cursor)
      path.push(cursor)
      cursor = candidates.get(cursor)
    }
    for (const id of path) {settled.add(id)}
  }

  /** 3) 项目桶：先按 snapshot.projects 建（顺序稳定，配额列与筛选器共用），再按首次出现补合成桶。 */
  /** @type {Map<string, any>} */
  const buckets = new Map()
  const bucketFor = (id, name, known) => {
    const existing = buckets.get(id)
    if (existing) {return existing}
    const created = {
      id,
      name,
      known,
      limit: null,
      active: null,
      total: 0,
      matchedCount: 0,
      roots: []
    }
    buckets.set(id, created)
    return created
  }
  for (const project of declaredProjects) {
    const id = typeof project?.id === 'string' ? project.id.trim() : ''
    if (id === '') {continue}
    const name =
      typeof project.name === 'string' && project.name.trim() !== '' ? project.name.trim() : id
    const entry = bucketFor(id, name, true)
    entry.limit = typeof project.limit === 'number' ? project.limit : null
    entry.active = typeof project.active === 'number' ? project.active : null
  }

  /** 4) 连边：能嵌的嵌到父下，断掉的（孤儿 / 自引用 / 成环 / 跨项目 / 血缘未知）一律落项目根。 */
  const nodeById = new Map()
  for (const node of nodes) {
    if (typeof node.id !== 'string' || node.id === '' || nodeById.has(node.id)) {continue}
    nodeById.set(node.id, node)
  }
  const parentOf = new Map()
  for (const node of nodes) {
    const bucket = bucketFor(node.projectId, syntheticName(node.projectId), false)
    bucket.total += 1
    const nestable =
      node.lineage === 'pending' &&
      typeof node.id === 'string' &&
      node.id !== '' &&
      !cut.has(node.id)
    const parent = nestable ? nodeById.get(node.claimedParentId) : undefined
    if (parent === undefined || parent === node) {
      if (node.lineage === 'pending')
        {node.lineage = cut.has(node.id) ? LINEAGE.cycle : LINEAGE.unknown}
      bucket.roots.push(node)
      continue
    }
    node.lineage = LINEAGE.child
    node.parentTaskId = node.claimedParentId
    parent.children.push(node)
    parentOf.set(node, parent)
  }

  /** 5) 定深 + 同层排序：迭代 BFS（森林，环已断；visited 是残余环的安全网，宁可断开也不重复下钻）。 */
  const visited = new Set()
  for (const bucket of buckets.values()) {
    bucket.roots.sort(compareSiblings)
    let frontier = bucket.roots.slice()
    for (const node of frontier) {node.depth = 0}
    while (frontier.length > 0) {
      const next = []
      for (const node of frontier) {
        if (visited.has(node)) {continue}
        visited.add(node)
        node.children.sort(compareSiblings)
        for (const child of node.children) {
          if (visited.has(child) || child === node) {continue}
          child.depth = node.depth + 1
          parentOf.set(child, node)
          next.push(child)
        }
      }
      frontier = next
    }
  }
  for (const node of nodes) {
    if (visited.has(node)) {continue}
    node.depth = 0
    node.lineage = node.lineage === LINEAGE.child ? LINEAGE.cycle : node.lineage
    bucketFor(node.projectId, syntheticName(node.projectId), false).roots.push(node)
    visited.add(node)
  }

  /** 6) 命中判定复用 filterCards（lanes + query 与泳道侧同一把尺），命中节点的整条祖先链留作上下文。 */
  for (const node of nodes) {node.matched = filterCards([node], filter).length > 0}
  const deepestFirst = nodes.slice().sort((a, b) => b.depth - a.depth)
  let contextCount = 0
  for (const node of deepestFirst) {
    node.visible = node.matched
    node.context = false
  }
  for (const node of deepestFirst) {
    if (!node.visible) {continue}
    const parent = parentOf.get(node)
    if (parent === undefined || parent.matched || parent.visible) {continue}
    parent.visible = true
    parent.context = true
    contextCount += 1
  }
  for (const node of nodes) {
    if (!node.visible) {continue}
    node.children = node.children.filter((child) => child.visible)
  }
  for (const bucket of buckets.values()) {bucket.roots = bucket.roots.filter((node) => node.visible)}

  const nodesById = new Map()
  for (const node of nodes) {
    if (node.matched) {
      const bucket = buckets.get(node.projectId)
      if (bucket) {bucket.matchedCount += 1}
    }
    if (typeof node.id === 'string' && node.id !== '' && !nodesById.has(node.id)) {
      nodesById.set(node.id, node)
    }
  }

  const counts = {
    all: rawTasks.length,
    byProject: {},
    root: 0,
    child: 0,
    orphan: 0,
    self: 0,
    cycle: 0,
    crossProject: 0,
    unknownLineage: 0
  }
  for (const [id, bucket] of buckets) {counts.byProject[id] = bucket.total}
  const anomalies = []
  for (const node of nodes) {
    if (node.lineage === LINEAGE.child) {counts.child += 1}
    else if (node.lineage === LINEAGE.root) {counts.root += 1}
    else if (node.lineage === LINEAGE.orphan) {counts.orphan += 1}
    else if (node.lineage === LINEAGE.self) {counts.self += 1}
    else if (node.lineage === LINEAGE.cycle) {counts.cycle += 1}
    else if (node.lineage === LINEAGE.cross) {counts.crossProject += 1}
    else {counts.unknownLineage += 1}
    node.lineageNote = lineageNote(node.lineage, node.claimedParentId)
    if (ANOMALY_KINDS.includes(node.lineage)) {
      anomalies.push({
        taskId: typeof node.id === 'string' ? node.id : '',
        projectId: node.projectId,
        kind: node.lineage,
        claimedParentId: node.claimedParentId
      })
    }
  }

  /** 7) dependsOn 边（呈现层，不做门控）：跨项目与快照外的上游都照样列出来。 */
  const edges = []
  for (const node of nodes) {
    const selfId = typeof node.id === 'string' ? node.id : ''
    if (selfId === '') {continue}
    for (const row of node.dep.rows) {
      const upstream = taskById.get(row.id)
      edges.push({
        from: selfId,
        to: row.id,
        fromProject: node.projectId,
        toProject: upstream === undefined ? null : projectBucketOf(upstream),
        status: row.status,
        satisfied: row.satisfied
      })
    }
  }

  const projectOptions = Array.from(buckets.values())
  const projects =
    selectedProjectId === ''
      ? projectOptions
      : projectOptions.filter((b) => b.id === selectedProjectId)
  return {
    view: 'tree',
    projects,
    projectOptions,
    nodesById,
    edges,
    anomalies,
    counts,
    nodeCount: nodes.length,
    visibleCount: projects.reduce((sum, bucket) => sum + bucket.matchedCount, 0),
    contextCount,
    selectedProjectId,
    revision: snapshot?.revision ?? 0
  }
}

/**
 * 树 → 可渲染的扁平行（深度优先，父在子前）。折叠只影响行数，不动任何计数——
 * 「把项目折起来」和「把项目筛掉」是两件事，混在一起就会让用户以为任务没了。
 * @param {ReturnType<typeof projectTree>} tree
 * @param {{ projects?: string[], tasks?: string[] }} [collapsed]
 * @returns {Array<{ kind: 'project'|'task', project: any, node: any, depth: number,
 *                  hasChildren: boolean, collapsed: boolean, context: boolean, matched: boolean }>}
 */
export function treeRows(tree, collapsed = EMPTY_COLLAPSE) {
  const hiddenProjects = new Set(Array.isArray(collapsed?.projects) ? collapsed.projects : [])
  const hiddenTasks = new Set(Array.isArray(collapsed?.tasks) ? collapsed.tasks : [])
  /** @type {any[]} */
  const rows = []
  for (const project of Array.isArray(tree?.projects) ? tree.projects : []) {
    const projectCollapsed = hiddenProjects.has(project.id)
    rows.push({
      kind: 'project',
      project,
      node: null,
      depth: 0,
      hasChildren: project.total > 0,
      collapsed: projectCollapsed,
      context: false,
      matched: project.matchedCount > 0
    })
    if (projectCollapsed) {continue}
    /** @type {any[]} */
    const pending = []
    for (let i = project.roots.length - 1; i >= 0; i -= 1) {pending.push(project.roots[i])}
    while (pending.length > 0) {
      const node = pending.pop()
      const nodeCollapsed = hiddenTasks.has(node.id)
      rows.push({
        kind: 'task',
        project,
        node,
        depth: node.depth + 1,
        hasChildren: node.children.length > 0,
        collapsed: nodeCollapsed,
        context: node.context,
        matched: node.matched
      })
      if (nodeCollapsed) {continue}
      for (let i = node.children.length - 1; i >= 0; i -= 1) {pending.push(node.children[i])}
    }
  }
  return rows
}

// ── E1 GitHub token 注入面（fleet.githubTokenStatus / setGithubToken / clearGithubToken 的呈现口径）──────
//
// 这一层只做**无内容字段**的翻译：worker 的返回体里从来不含 token（见 shared/fleet-protocol.mjs
// 的 D43 契约与 worker/main.mjs 的写入口），这里也**只挑已知的几个字段**，未识别的键一律不进
// 看板状态——万一 worker 哪天多回一个含内容的字段，呈现层不会替它把它画到 DOM 上。

/** 状态三态标签。`unknown` 单独成态：宿主读失败 ≠ 未配置，混在一起会把好机器说成没配。 */
export const TOKEN_STATE_LABELS = {
  configured: '已配置',
  absent: '未配置',
  unknown: '宿主读失败'
}

/**
 * fleet.githubTokenStatus → 三态（'configured' | 'absent' | 'unknown'）。
 * 优先认 `state`（worker 现职给 'present'|'absent'|'unreadable'），退回 `configured`：
 * shared 契约写的是三态布尔，**null = 宿主读失败，不许塌成「未配置」**，所以只有显式
 * true/false 才分别判成已配置/未配置，其余（缺省、null、错型）一律 unknown。
 * @param {{ state?: unknown, configured?: unknown }|null|undefined} status
 * @returns {'configured'|'absent'|'unknown'}
 */
export function tokenStateOf(status) {
  if (status === null || typeof status !== 'object') {return 'unknown'}
  const state = typeof status.state === 'string' ? status.state.trim() : ''
  if (state === 'present') {return 'configured'}
  if (state === 'absent') {return 'absent'}
  if (state === 'unreadable') {return 'unknown'}
  if (status.configured === true) {return 'configured'}
  if (status.configured === false) {return 'absent'}
  return 'unknown'
}

/** 写入时刻（插件自记的 ISO，见 GITHUB_TOKEN_SET_AT_STORAGE_KEY）→ 本地 `YYYY-MM-DD HH:mm`；坏值空串。 */
export function formatTokenSetAt(value) {
  if (typeof value !== 'string' || value.trim() === '') {return ''}
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) {return ''}
  const pad = (n) => String(n).padStart(2, '0')
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    ` ${pad(date.getHours())}:${pad(date.getMinutes())}`
  )
}

/**
 * 状态面读数 → 看板要的展示字段（全是无内容字段：三态、长度、时刻、protection）。
 * @param {unknown} status fleet.githubTokenStatus 的返回体（可为 null = 还没读到 / 请求失败）
 * @returns {{ state: 'configured'|'absent'|'unknown', label: string, lengthText: string,
 *             setAtText: string, protection: string|null, protectionText: string,
 *             unavailable: boolean, keyText: string }}
 */
export function tokenView(status) {
  const state = tokenStateOf(status)
  const raw = status !== null && typeof status === 'object' ? status : {}
  const length =
    typeof raw.length === 'number' && Number.isFinite(raw.length) && raw.length > 0
      ? raw.length
      : null
  const protection =
    typeof raw.protection === 'string' && raw.protection.trim() !== ''
      ? raw.protection.trim()
      : null
  return {
    state,
    label: TOKEN_STATE_LABELS[state],
    lengthText: length === null ? '—' : String(length),
    setAtText: formatTokenSetAt(raw.setAt),
    protection,
    protectionText: protection ?? '未知',
    // 只有显式读到 'unavailable' 才闸住提交：读不到状态时放行，让 worker 响亮拒绝而不是前端猜。
    unavailable: protection === 'unavailable',
    keyText: typeof raw.key === 'string' ? raw.key : ''
  }
}

/**
 * fleet.setGithubToken 的返回体 → 写后回执（同样只取无内容字段）。
 * `verified` 是 worker 的「写后回读长度一致」判定，三态里 null = 这条宿主没给这个读数。
 * @param {unknown} result
 * @returns {{ lengthText: string, protectionText: string, verifiedText: string, keyText: string }}
 */
export function tokenWriteReceipt(result) {
  const raw = result !== null && typeof result === 'object' ? result : {}
  const length =
    typeof raw.length === 'number' && Number.isFinite(raw.length) && raw.length > 0
      ? raw.length
      : null
  const protection =
    typeof raw.protection === 'string' && raw.protection.trim() !== ''
      ? raw.protection.trim()
      : null
  const verified = typeof raw.verified === 'boolean' ? raw.verified : null
  return {
    lengthText: length === null ? '—' : String(length),
    protectionText: protection ?? '未知',
    verifiedText: verified === null ? '未知' : verified ? '回读长度一致' : '回读长度不一致',
    keyText: typeof raw.key === 'string' ? raw.key : ''
  }
}

/** 清除回执的四种口径 → 一句话标签。`noop`（幂等）与 `unconfirmed` 绝不能共用「已清除」。 */
export const TOKEN_CLEAR_LABELS = {
  cleared: '已清除',
  noop: '无需清除',
  unconfirmed: '未确认清除',
  unknown: '清除结果未知'
}

/**
 * fleet.clearGithubToken 的返回体 → 清除回执（只取无内容字段）。
 *
 * 只看 `cleared` 一个布尔会把两种完全不同的 false 混成一种：键本来就不存在（幂等成功）与
 * 删了但回读还在（没清掉）。worker 给了解剖字段就按证据强度判，一个证据都没给时才退回
 * 老契约口径（`{ ok, key, cleared, protection }` 里 false 即幂等）。
 *
 * @param {unknown} result
 * @returns {{ outcome: 'cleared'|'noop'|'unconfirmed'|'unknown', label: string, ok: boolean,
 *             detailText: string, protectionText: string, keyText: string }}
 */
export function tokenClearReceipt(result) {
  const raw = result !== null && typeof result === 'object' ? result : {}
  const cleared = typeof raw.cleared === 'boolean' ? raw.cleared : null
  // 三态：true/false 照收，显式 null = worker 读了但读失败，字段缺席 = 这版 worker 没给这条证据。
  const presentBefore =
    typeof raw.presentBefore === 'boolean'
      ? raw.presentBefore
      : raw.presentBefore === null
        ? null
        : undefined
  const confirmedAbsent =
    typeof raw.confirmedAbsent === 'boolean'
      ? raw.confirmedAbsent
      : raw.confirmedAbsent === null
        ? null
        : undefined

  let outcome
  if (cleared === true || (presentBefore === true && confirmedAbsent === true)) {outcome = 'cleared'}
  // 事后回读还在，或键本来在却没能确认它没了：这是「没清掉」，不许借 cleared:false 报成幂等成功。
  else if (confirmedAbsent === false || presentBefore === true) {outcome = 'unconfirmed'}
  else if (confirmedAbsent === true) {outcome = 'noop'}
  else if (presentBefore === null || confirmedAbsent === null) {outcome = 'unknown'}
  else if (cleared === false) {outcome = 'noop'}
  else {outcome = 'unknown'}

  const protection =
    typeof raw.protection === 'string' && raw.protection.trim() !== ''
      ? raw.protection.trim()
      : null
  const hadSetAt = raw.hadSetAt === true
  const setAtCleared = raw.setAtCleared === true
  // 时刻与 token 要同生共死：worker 没清掉 setAt 时状态面会读成「未配置 + 三天前写入」，得说明白。
  const setAtNote = hadSetAt && !setAtCleared ? ' · 但写入时刻没清掉' : ''
  const detail = {
    cleared: `宿主删掉了这条键${setAtNote}`,
    noop: `本机本来就没有这条键，重复清除是幂等成功${setAtNote}`,
    unconfirmed: `删除请求没报错，但没能确认这条键真的没了${setAtNote}`,
    unknown: `宿主读取失败，无法判定这条键在不在${setAtNote}`
  }[outcome]

  return {
    outcome,
    label: TOKEN_CLEAR_LABELS[outcome],
    ok: outcome === 'cleared' || outcome === 'noop',
    detailText: detail,
    protectionText: protection ?? '未知',
    keyText: typeof raw.key === 'string' ? raw.key : ''
  }
}
