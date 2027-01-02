/**
 * 任务状态机、看板投影、拆单依赖（F-106）判定的共享常量与纯函数。worker、editor、测试共用；
 * 改这里要三处同步。依赖判定只有这一份实现：store 认领门控与看板徽标读到的口径必须一致，
 * 否则「队列里显示依赖已满足却被卡住」这类分歧无法解释。
 */

/** @typedef {'pending_approval'|'queued'|'running'|'wait_review'|'done'|'failed'|'paused'} TaskStatus */
export const TASK_STATUSES = [
  'pending_approval',
  'queued',
  'running',
  'wait_review',
  'done',
  'failed',
  'paused'
]

/** 占用并发名额的状态。 */
export const ACTIVE_STATUSES = ['queued', 'running', 'wait_review']

/** 名额语义：真正占 agent 槽位的状态（queued 是待派发，不占）。调度器/看板计量都用它。 */
export const SLOT_STATUSES = ['running', 'wait_review']

/**
 * 允许的状态迁移；不在表内的迁移必须抛错。
 * - running → queued 未开放：超时续跑走 paused → queued 或重建 run，避免绕过护栏。
 * - failed → queued 是唯一的失败复用通道（带答复重跑）。
 */
export const TASK_TRANSITIONS = {
  pending_approval: ['queued', 'failed'],
  queued: ['running', 'pending_approval', 'failed'],
  running: ['wait_review', 'paused', 'failed'],
  wait_review: ['done', 'failed', 'queued'],
  paused: ['queued', 'failed'],
  failed: ['queued'],
  done: []
}

/** @typedef {'needs_you'|'running'|'review'|'queued'|'done'} BoardLane */
export const BOARD_LANES = ['needs_you', 'running', 'review', 'queued', 'done']

const LANE_BY_STATUS = {
  pending_approval: 'needs_you',
  paused: 'needs_you',
  running: 'running',
  wait_review: 'review',
  queued: 'queued',
  done: 'done',
  failed: 'done'
}

/** @param {TaskStatus} status @returns {BoardLane} */
export function laneForStatus(status) {
  return LANE_BY_STATUS[status] ?? 'queued'
}

/** @param {TaskStatus} from @param {TaskStatus} to */
export function canTransition(from, to) {
  return (TASK_TRANSITIONS[from] ?? []).includes(to)
}

/** 只有 done 是调度意义上的终点；failed 仍可带答复复用。 @param {TaskStatus} status */
export function isTerminal(status) {
  return status === 'done'
}

// ── 拆单依赖（F-106：依赖满足才启动）───────────────────────────────────────────

/** 依赖满足的唯一口径：上游 done。failed/paused/wait_review 都不算（上游失败时下游留在队列，人工驳回或续跑，不自动失败）。 */
export const DEPENDENCY_SATISFIED_STATUS = 'done'

/** dependsOn 入参形状归一：只留非空字符串并去重（保持首次出现顺序）；非数组按空依赖处理。 */
export function normalizeDependsOn(value) {
  if (!Array.isArray(value)) {return []}
  /** @type {string[]} */
  const ids = []
  for (const item of value) {
    if (typeof item !== 'string' || item.trim() === '') {continue}
    if (!ids.includes(item)) {ids.push(item)}
  }
  return ids
}

/**
 * 依赖门控：dependsOn 里每个上游都必须已 done，否则不允许派发。
 * 缺失的上游按「未满足」计（fail-closed）：依赖不可验证时宁可等人工处理，也不抢跑。
 * store 没有删除任务的路径，'missing' 只在手工改库 / 脏数据时出现。
 * @param {string[]|null|undefined} dependsOn
 * @param {(id: string) => TaskStatus|string|null|undefined} statusOf 上游 id → 状态；查不到返回 nullish
 * @returns {{ ok: boolean, blocked: Array<{ id: string, status: string }> }} blocked 保持 dependsOn 顺序
 */
export function dependencyGate(dependsOn, statusOf) {
  /** @type {Array<{ id: string, status: string }>} */
  const blocked = []
  for (const id of normalizeDependsOn(dependsOn)) {
    const status = statusOf(id)
    if (status !== DEPENDENCY_SATISFIED_STATUS) {
      blocked.push({ id, status: status == null || status === '' ? 'missing' : String(status) })
    }
  }
  return { ok: blocked.length === 0, blocked }
}

/**
 * DFS 环检测：把「taskId 依赖 dependsOn」这组边并入已有依赖图后，从 taskId 出发能否走回自己。
 * 只报告**经过 taskId** 的环（这次改动造成的失控），存量图里既有的环不归本次负责。
 * @param {string} taskId
 * @param {string[]|null|undefined} dependsOn 拟加入的依赖
 * @param {(id: string) => string[]|null|undefined} depsOf 已有图：节点 → 它的依赖列表
 * @returns {string[]|null} 成环返回环路径（首尾同为 taskId，方向 = 「X 依赖 Y」），否则 null
 */
export function findDependencyCycle(taskId, dependsOn, depsOf) {
  if (typeof taskId !== 'string' || taskId === '') {return null}
  /** @type {Set<string>} 已完整展开过的节点：避免菱形依赖重复遍历（也挡住存量环造成的死循环）。 */
  const settled = new Set()
  const walk = (node, path) => {
    if (node === taskId) {return [...path, taskId]}
    if (settled.has(node)) {return null}
    settled.add(node)
    for (const next of normalizeDependsOn(depsOf(node))) {
      const found = walk(next, [...path, node])
      if (found !== null) {return found}
    }
    return null
  }
  for (const dep of normalizeDependsOn(dependsOn)) {
    const found = walk(dep, [taskId])
    if (found !== null) {return found}
  }
  return null
}

/** 环路径的人读文案（依赖方向：`X → Y` 读作「X 依赖 Y」）；不去重——首尾同 id 正是环的证据。 @param {string[]} cycle */
export function formatDependencyCycle(cycle) {
  if (!Array.isArray(cycle)) {return ''}
  return cycle.filter((item) => typeof item === 'string' && item !== '').join(' → ')
}
