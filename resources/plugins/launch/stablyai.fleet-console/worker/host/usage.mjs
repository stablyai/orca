/**
 * F-303 TUI 底座的 token 采集（纯函数层，无 host/store 依赖）。
 *
 * 背景：无头底座（F-203）的 usage 从 terminal JSONL 的 result 事件入账（见
 * worker/scheduler/fleet-scheduler.mjs 的 ingestRunnerEvents），TUI 底座（F-202）既没有
 * 事件流也没有 result 行——token 数只在 orca 的 Agent Session History 里，host call
 * `agent.listSessions`（host API ≥1.9 / capability history:read，见 worker/host/orca-host.mjs
 * 的方法表）按 workspace 给出每个会话的累计 `totalTokens`。
 *
 * 差分口径（关键取舍）：`store.updateUsage` 是**增量**语义（`tokens_total = COALESCE(tokens_total,0)+?`），
 * 而 listSessions 的 `totalTokens` 是**会话累计**口径，两者不能直接相加，否则每 tick 重复入账。
 * 这里用「任务在 store 里已入账的 tokens」当差分基线：
 *
 *   delta = Σ(该任务 workspace 下所有会话的 totalTokens) − (store.getUsage(taskId).tokens ?? 0)
 *   delta > 0 才 updateUsage({ tokens: delta })
 *
 * 选它而不是另建一份 kv/内存水位线，理由：
 * - 基线落在 tasks.tokens_total 列里，**重启后天然还在**，不会把历史重新数一遍（内存 Map 会在
 *   worker 重启后从 0 开始，同一批会话累计值被二次入账，虚高到真实值的 N 倍）；
 * - TUI 任务的 tokens 通道**只有这一个写者**：hooks 只写 turns（fleet-hooks.mjs:291），
 *   scheduler 的 headless 分支只对无头 agentKind 生效（orca-runner.pollEvents 过滤
 *   isHeadlessAgentKind），所以 tokens_total 对 TUI 任务等价于「本通道已入账值」；
 * - 不需要给 store 加方法（store 与契约都不在本波次的改动范围）。
 *
 * 代价（如实）：delta ≤ 0 时不动账——宿主历史里查不到该 workspace 的会话（SSH / WSL /
 * paired `runtime:` 宿主的 workspace 永不匹配，见 plugin-host-api-agent-history.ts:37-43）、
 * 或会话被历史裁剪（truncated）导致观测值暂时变小，都只是这一轮不入账，后续增长仍会补上；
 * 反过来观测值永远不可能「超过」真实累计，所以这条通道不会虚高，只会漏记。
 */

/** 采集对象的任务状态（跑完待评审也要收口最后一批 token；其余状态不入账）。 */
export const TUI_USAGE_STATUSES = Object.freeze(['running', 'wait_review'])

/** `agent.listSessions` 的单页上限（host 侧 PLUGIN_AGENT_SESSION_LIST_LIMIT = 200）。 */
export const AGENT_SESSION_LIST_LIMIT = 200

/**
 * 「这条通道压根不可用」的错误 code（runner.pollUsage 抛、调度器识别）。
 * 放纯函数模块是为了让 host 层与 scheduler 层共用一个字面量而互不 import
 * （调度器只依赖 store/runner 契约 + 本模块，见 fleet-scheduler.mjs 文件头的职责边界）。
 */
export const RUNNER_USAGE_UNSUPPORTED = 'usage_unsupported'

/** 非负有限数（会话 token 字段的兜底清洗；脏值按 0 计）。 @param {unknown} value @returns {number} */
function asTokenCount(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

/**
 * 某个 workspace 的会话累计 tokens 之和（只认 workspaceId 精确匹配的行）。
 * 宿主返回的行形状（plugin-host-api-agent-history.ts:26-59）：
 * `{ sessionId, agent, title, workspaceId: string|null, hostId, branch, createdAt, updatedAt,
 *    messageCount, totalTokens, running }`。
 * workspaceId 为 null 的行（本机历史里找不到对应 workspace）不计入——归不到某个任务就不记。
 * @param {unknown} sessions listSessions 的 sessions 数组（非数组按空处理）
 * @param {string|null|undefined} workspaceId 任务的 workspace id（'launched' 事件的 runId）
 * @returns {number} 累计 tokens（无匹配行时 0）
 */
export function sumWorkspaceSessionTokens(sessions, workspaceId) {
  if (typeof workspaceId !== 'string' || workspaceId === '') {return 0}
  if (!Array.isArray(sessions)) {return 0}
  let total = 0
  for (const session of sessions) {
    if (!session || typeof session !== 'object') {continue}
    if (/** @type {{ workspaceId?: unknown }} */ (session).workspaceId !== workspaceId) {continue}
    total += asTokenCount(/** @type {{ totalTokens?: unknown }} */ (session).totalTokens)
  }
  return total
}

/**
 * 本轮该入账的增量（非负整数）。观测值 ≤ 已入账值时返回 0（不入账、更不倒扣）。
 * @param {unknown} observedTokens 本轮 listSessions 看到的累计值
 * @param {unknown} creditedTokens store.getUsage().tokens（可能是 null：从未入账）
 * @returns {number} 0 表示本轮不动账
 */
export function computeUsageCredit(observedTokens, creditedTokens) {
  const observed = asTokenCount(observedTokens)
  const credited = asTokenCount(creditedTokens)
  const delta = observed - credited
  if (!Number.isFinite(delta) || delta <= 0) {return 0}
  return Math.trunc(delta)
}
