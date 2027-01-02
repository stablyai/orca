/**
 * 项目级饥饿（D8）纯函数：占槽明细 → 处于饥饿的项目列表。
 *
 * 单独成模块是为了让 observer 的入口模块图不静态依赖 fleet-scheduler.mjs（D12）：
 * scheduler 模块缺失时 worker 仍能启动，快照 starvation 与调度器 queue_starved 审计继续同口径。
 * 本文件不得 import 任何 scheduler 实现——它必须能独立解析。
 */

/** 单项目占槽上限的缺省值（设计稿 §1.4 每项目 3 名主智能体）；scheduler 配置复用此值。 */
export const DEFAULT_PROJECT_LIMIT = 3

/** ISO 时刻 → 距今秒数（负数夹到 0：宿主时钟回拨/未来时间戳不该出现负时长）。未知返回 null。 */
function ageSeconds(iso, nowMs) {
  const ms = typeof iso === 'string' ? Date.parse(iso) : Number.NaN
  if (!Number.isFinite(ms) || !Number.isFinite(nowMs)) {
    return null
  }
  return Math.max(0, Math.floor((nowMs - ms) / 1000))
}

/**
 * 占槽明细 → 处于饥饿的项目列表（纯函数，不写库）。
 * 输出即 `queue_starved` 的 detail，也是 `fleet.snapshot.starvation` 的元素（额外带 title）。
 * @param {Array<{ projectId: string, holders: Array<{ taskId: string, status: string, title?: string, updatedAt: string|null }>, blockedCount: number, oldestQueuedAt: string|null }>} occupancy
 * @param {{ projectLimit: number, nowMs: number }} options projectLimit = 单项目占槽上限；nowMs = 毫秒时钟
 * @returns {Array<{ projectId: string, projectLimit: number, blockedCount: number, oldestQueuedAt: string|null, holders: Array<{ taskId: string, status: string, title: string, ageSec: number|null }> }>}
 */
export function computeStarvation(occupancy, { projectLimit, nowMs } = {}) {
  const limit = Number.isFinite(projectLimit) ? projectLimit : DEFAULT_PROJECT_LIMIT
  const out = []
  for (const entry of Array.isArray(occupancy) ? occupancy : []) {
    const holders = Array.isArray(entry?.holders) ? entry.holders : []
    const blockedCount = Number.isFinite(entry?.blockedCount) ? entry.blockedCount : 0
    if (blockedCount <= 0) {
      continue
    }
    if (holders.length < limit) {
      continue
    }
    out.push({
      projectId: entry.projectId,
      projectLimit: limit,
      blockedCount,
      oldestQueuedAt: entry.oldestQueuedAt ?? null,
      holders: holders.map((holder) => ({
        taskId: holder.taskId,
        status: holder.status,
        title: typeof holder.title === 'string' ? holder.title : '',
        ageSec: ageSeconds(holder.updatedAt, nowMs)
      }))
    })
  }
  return out
}
