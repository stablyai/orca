/**
 * 右栏迷你面板投影（F-504，纯函数、无 React、无 orca 运行时依赖）：FleetSnapshot → 面板视图模型。
 *
 * 为什么单独成文件：panel-mini.tsx 是 orca components 面板（sucrase 固定
 * `jsxRuntime: 'automatic'` / `jsxImportSource: 'orca'`，见
 * src/main/plugins/source-loading/plugin-source-sucrase-transform.ts:35-36），在 vitest 里只能借
 * testing/orca-stub.tsx 的内存 'orca' 跑起来；把计数、名额、排序、提示文案这些**会静默回归**的
 * 逻辑收在无 JSX 的模块里，测试直接调真函数、断言硬编码期望值。
 *
 * 口径与看板一致（同一份数据不能两处各算各的）：
 * - lane / lane 计数：复用 editor/board-projection.mjs 的 projectBoard（laneForStatus +
 *   BOARD_LANES，failed 落 done lane，见 shared/fleet-core.mjs:42-56）；
 * - 并发占用：`used = running + wait_review`（SLOT_STATUSES，shared/fleet-core.mjs:22），
 *   `cap = min(globalCap, Σ projects.limit)`（globalCap 非法时退回 Σ 项目 limit），capSource 标出
 *   是否被全局上限压低——与 board 的 meter 同一套规则；
 * - 状态/时长文案：STATUS_LABELS / LANE_TITLES / formatElapsed 也来自 board-projection，
 *   面板与看板措辞不会漂移。
 *
 * 色板（orca Badge tone：neutral|accent|success|warning|danger，见
 * .orca/types/orca/index.d.ts 的 Tone）：
 * - 需要人的三种状态（pending_approval / paused / wait_review）一律 warning —— PRD F-505 把
 *   「待审 + 需要你」合成一个告警口径，这里保持一致；
 * - running / 未派发排队 → accent / neutral；done → success；failed → danger。
 */
import { SLOT_STATUSES, laneForStatus } from '../shared/fleet-core.mjs'
import {
  LANE_TITLES,
  STATUS_LABELS,
  formatElapsed,
  projectBoard
} from '../editor/board-projection.mjs'

/** 需要人的状态（panel 徽标 + 排序优先级用；lane 口径由 laneForStatus 决定，不在此重复）。 */
export const ATTENTION_STATUSES = ['pending_approval', 'paused', 'wait_review']
/** done / failed 之后 worktree 可回收（F-405 只做提示层；删除面是 worker 侧的 fleet.recycle，见 shared/fleet-protocol.mjs）。 */
export const RECYCLABLE_STATUSES = ['done', 'failed']
/** 迷你面板宽度有限，默认只列最紧急的前若干条（其余「还有 N 条」收口）。 */
export const MINI_TASK_LIMIT = 6
/** 待回收 worktree 提示最多列几条（超出只报总数）。 */
export const MINI_CLEANUP_LIMIT = 3
/** 行序 = 紧急度：需要你 → 待审 → 运行中 → 排队 → 完成（lane 口径见 shared/fleet-core.mjs:40）。 */
export const MINI_LANE_ORDER = ['needs_you', 'review', 'running', 'queued', 'done']
/** 状态 → Badge tone（见文件头色板说明）。 */
export const STATUS_TONES = {
  pending_approval: 'warning',
  paused: 'warning',
  wait_review: 'warning',
  running: 'accent',
  queued: 'neutral',
  done: 'success',
  failed: 'danger'
}
/** 空快照（panel 首帧请求未回来时的占位，形状与 shared/fleet-protocol.mjs emptySnapshot 一致）。 */
export const EMPTY_VIEW = Object.freeze({
  counts: { all: 0, needs_you: 0, running: 0, review: 0, queued: 0, done: 0 },
  attention: 0,
  review: 0,
  running: 0,
  queued: 0,
  failed: 0,
  unseen: 0,
  recyclable: 0,
  capacity: { used: 0, cap: 0, capSource: 'projects', label: '运行中 0 / 名额 0' }
})

/** @param {unknown} value @returns {number} */
const countOf = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : 0)

/**
 * 状态 → Badge tone；未知状态按 neutral（快照可能来自更旧的 worker）。
 * @param {string|null|undefined} status
 * @returns {'neutral'|'accent'|'success'|'warning'|'danger'}
 */
export function toneForStatus(status) {
  return STATUS_TONES[/** @type {keyof typeof STATUS_TONES} */ (status)] ?? 'neutral'
}

/**
 * 面板头部徽标：有待审/需要你 → warning（PRD F-505 的告警口径），其次有运行中 → accent，
 * 全空 → neutral 的「空闲」。
 * @param {object} [snapshot]
 * @returns {{ tone: 'neutral'|'accent'|'warning', text: string, attention: number }}
 */
export function headerBadge(snapshot) {
  const counts = miniCounts(snapshot)
  const attention = counts.needs_you + counts.review
  if (attention > 0) {
    return { tone: 'warning', text: `${attention} 需要处理`, attention }
  }
  if (counts.running > 0) {
    return { tone: 'accent', text: `${counts.running} 运行中`, attention }
  }
  return { tone: 'neutral', text: '空闲', attention }
}

/**
 * 分 lane 计数 + 面板要用的派生计数。counts 直接取 projectBoard（未过滤的全量 lane 计数）。
 * @param {object} [snapshot]
 * @returns {{ all: number, needs_you: number, running: number, review: number, queued: number,
 *   done: number, attention: number, reviewCount: number, runningCount: number, queuedCount: number,
 *   failed: number, unseen: number, recyclable: number }}
 */
export function miniCounts(snapshot) {
  const tasks = Array.isArray(snapshot?.tasks) ? snapshot.tasks : []
  const board = projectBoard(snapshot ?? {})
  const byLane = board.counts
  const failed = tasks.filter((task) => task?.status === 'failed').length
  const unseen = tasks.filter((task) => task?.unseen === true).length
  const recyclable = tasks.filter((task) => RECYCLABLE_STATUSES.includes(task?.status)).length
  const needsYou = countOf(byLane.needs_you)
  const review = countOf(byLane.review)
  const running = countOf(byLane.running)
  const queued = countOf(byLane.queued)
  return {
    all: countOf(byLane.all),
    needs_you: needsYou,
    running,
    review,
    queued,
    done: countOf(byLane.done),
    attention: needsYou + review,
    reviewCount: review,
    runningCount: running,
    queuedCount: queued,
    failed,
    unseen,
    recyclable
  }
}

/**
 * 并发名额（与 board 的 meter 同口径）：used = running+wait_review，cap = min(globalCap, Σlimit)。
 * label 是状态栏/面板共用文案（≤64 字符，满足 statusBar 的 text 上限）。
 * @param {object} [snapshot]
 * @returns {{ used: number, cap: number, capSource: 'global'|'projects', label: string }}
 */
export function miniCapacity(snapshot) {
  const board = projectBoard(snapshot ?? {})
  const used = countOf(board.concurrency?.used)
  const cap = countOf(board.concurrency?.cap)
  return {
    used,
    cap,
    capSource: board.capSource === 'global' ? 'global' : 'projects',
    label: `运行中 ${used} / 名额 ${cap}`
  }
}

/** 排序权重：lane 紧急度优先，同 lane 内 updatedAt 新→旧，再按 id 稳定兜底。 */
const laneRank = (lane) => {
  const index = MINI_LANE_ORDER.indexOf(lane)
  return index === -1 ? MINI_LANE_ORDER.length : index
}

/**
 * 面板任务行（F-504「前若干任务」）：紧急度 → 时间新→旧，取前 limit 条。
 * @param {object} [snapshot]
 * @param {{ limit?: number }} [options]
 * @returns {Array<{ id: string, title: string, status: string, lane: string, laneTitle: string,
 *   label: string, tone: string, elapsed: string, updatedAt: string, unseen: boolean,
 *   attention: boolean, paneKey: string|null, branch: string|null }>}
 */
export function miniRows(snapshot, options = {}) {
  const tasks = Array.isArray(snapshot?.tasks) ? snapshot.tasks : []
  const limit =
    Number.isFinite(options.limit) && options.limit > 0
      ? Math.floor(options.limit)
      : MINI_TASK_LIMIT
  const rows = tasks.map((task) => {
    const lane = task?.lane ?? laneForStatus(task?.status)
    return {
      id: String(task?.id ?? ''),
      title:
        typeof task?.title === 'string' && task.title !== '' ? task.title : String(task?.id ?? '—'),
      status: String(task?.status ?? ''),
      lane,
      label:
        STATUS_LABELS[/** @type {keyof typeof STATUS_LABELS} */ (task?.status)] ??
        String(task?.status ?? ''),
      laneTitle: LANE_TITLES[/** @type {keyof typeof LANE_TITLES} */ (lane)] ?? lane,
      tone: toneForStatus(task?.status),
      elapsed: formatElapsed(countOf(task?.elapsedMs)),
      updatedAt: String(task?.updatedAt ?? ''),
      unseen: task?.unseen === true,
      attention: ATTENTION_STATUSES.includes(task?.status),
      /** 终端聚焦（F-503）可用的 paneKey；没有就不给行挂 onPress。 */
      paneKey: typeof task?.paneKey === 'string' && task.paneKey !== '' ? task.paneKey : null,
      branch: typeof task?.branch === 'string' && task.branch !== '' ? task.branch : null
    }
  })
  rows.sort(
    (a, b) =>
      laneRank(a.lane) - laneRank(b.lane) ||
      Number(b.attention) - Number(a.attention) ||
      String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')) ||
      a.id.localeCompare(b.id)
  )
  return rows.slice(0, limit)
}

/**
 * 单条任务的 worktree 回收提示（F-405）。TaskView 只有 worktreeName/branch（不含绝对路径：
 * worker/observer/observer.mjs 的投影没有该字段，路径由 worker/surface/cleanup.mjs 走
 * `workspace.list` 补齐），所以面板侧只给「删哪个、怎么删」的人话。
 * @param {object} task
 * @returns {string|null} null = 该任务不需要回收提示（非 done/failed，或没有任何 worktree 线索）
 */
export function cleanupHint(task) {
  if (!task || !RECYCLABLE_STATUSES.includes(task.status)) {return null}
  const name =
    typeof task.worktreeName === 'string' && task.worktreeName !== '' ? task.worktreeName : null
  const branch = typeof task.branch === 'string' && task.branch !== '' ? task.branch : null
  if (name === null && branch === null) {return null}
  const what = name ?? branch
  const extra = name !== null && branch !== null ? `（分支 ${branch}）` : ''
  return `${task.id} 已结束：手动删除工作区 ${what}${extra}（回收走 fleet.recycle 或手删目录，侧栏只做提示、不自动回收）`
}

/**
 * 待回收 worktree 线索汇总（F-405 提示层）。F-758：面板没有路径、没有判据，`count` 只是
 * 「有终态任务留下了 worktree 线索」这个**必要条件**，不是盘上实存数——不许渲染成「N 个待回收」，
 * 权威清单由 `fleet.cleanup` 的 worker 消息给（worker/surface/cleanup.mjs 走 fs.stat 三分账）。
 * @param {object} [snapshot]
 * @param {{ limit?: number }} [options]
 * @returns {{ count: number, shown: number, items: Array<{ id: string, title: string, hint: string }> }}
 */
export function cleanupHints(snapshot, options = {}) {
  const tasks = Array.isArray(snapshot?.tasks) ? snapshot.tasks : []
  const limit =
    Number.isFinite(options.limit) && options.limit > 0
      ? Math.floor(options.limit)
      : MINI_CLEANUP_LIMIT
  const items = []
  for (const task of tasks) {
    const hint = cleanupHint(task)
    if (hint === null) {continue}
    items.push({ id: String(task?.id ?? ''), title: String(task?.title ?? ''), hint })
  }
  return { count: items.length, shown: Math.min(items.length, limit), items: items.slice(0, limit) }
}

/**
 * 面板视图模型（一次算全，panel-mini.tsx 只做 tone→组件的映射）。
 * @param {object|null|undefined} snapshot
 * @param {{ limit?: number }} [options]
 * @returns {{ ready: boolean, revision: number, counts: ReturnType<typeof miniCounts>,
 *   capacity: ReturnType<typeof miniCapacity>, badge: ReturnType<typeof headerBadge>,
 *   rows: ReturnType<typeof miniRows>, rest: number, cleanup: ReturnType<typeof cleanupHints>,
 *   stale: boolean }}
 */
export function miniView(snapshot, options = {}) {
  if (snapshot == null)
    {return {
      ...EMPTY_VIEW,
      ready: false,
      revision: 0,
      badge: headerBadge(null),
      rows: [],
      rest: 0,
      cleanup: cleanupHints(null),
      stale: true
    }}
  const counts = miniCounts(snapshot)
  const rows = miniRows(snapshot, options)
  return {
    ready: true,
    revision: countOf(snapshot.revision),
    counts,
    attention: counts.attention,
    review: counts.review,
    running: counts.running,
    queued: counts.queued,
    failed: counts.failed,
    unseen: counts.unseen,
    recyclable: counts.recyclable,
    capacity: miniCapacity(snapshot),
    badge: headerBadge(snapshot),
    rows,
    rest: Math.max(0, counts.all - rows.length),
    cleanup: cleanupHints(snapshot),
    stale: false
  }
}
