/**
 * D11：用每轮 agents.list 的对账结果，兜住「宿主 agent 状态事件丢了」导致的漏收口。
 *
 * WHY：任务的收口（running → wait_review）原本只依赖宿主推来的 agent.status.changed；
 * worker 重启 / dev reload 窗口里推来的事件会永久丢失，于是已经跑完、停在空闲提示符的 TUI
 * 会话会一直挂到超时，还会触发一次自动续跑白起一个 pane。observer 每轮本就在轮询 agents.list
 * （返回每个 agent 终端的 state: working|blocked|waiting|done + stateStartedAt），此前只缓存
 * 不用来对账；这里把它与「仍是 running 的任务」对上，产出应交给既有事件路径收口的命中项。
 *
 * 口径（宁缺毋滥，绝不据「匹配不到」判失败/判丢失）：
 * - 只认 state === 'done'：working/blocked/waiting 一律不产出——还在下结论的任务不能提前收口。
 * - 只认任务当前 status === 'running'：已是别的状态（含已被别的路径收口）不再产出。
 * - 只认能用 terminalId 或 paneKey 匹配上的：匹配不到只说明该 pane 不在本轮查到的 agent 列表
 *   （或已不在列表），不能据此判失败/丢失——不产出。
 * - 无头任务（时间线没有 launched 的 paneKey）不参与：它们没有 agent 终端可对账。
 * - 每个任务至多命中一条（匹配到即收口，不叠加）。
 *
 * @param {{
 *   tasks?: Array<{ taskId?: unknown, status?: unknown, terminalId?: unknown, paneKey?: unknown }>,
 *   agents?: Array<{ terminalId?: unknown, state?: unknown, stateStartedAt?: unknown, sessionId?: unknown }>
 * }} [input]
 *   tasks：store 里 status=running 的任务，含其最近一条 launched 事件里的 paneKey（及可能的
 *     terminalId，二者都当作「该任务的终端键」参与匹配）。
 *   agents：agents.list 返回的 agents 数组。
 * @returns {Array<{ taskId: string, terminalId: string, state: 'done', stateStartedAt: number|null,
 *   sessionId?: string }>} 需要收口的命中项（sessionId 仅在宿主给了才带）。
 */
/**
 * D14：解析 running 任务所在 workspace，供按 workspace 调 `agents.list { workspaceId }`。
 *
 * `agents.list` 的 `workspaceId` 与 `workspace.list` 行的 `id` 同属一个 id 空间（`identity:<key>`
 * 或裸 worktree id，见 `plugin-host-workspace-list.ts` 的 `pluginWorkspaceId`），**不是**事件里的
 * `workspaceId`（那是另一套 worktree id）。两条解析依据，强到弱：
 * - `launched.runId`：`workspace.create` 返回的 workspaceId 原样落进时间线，与行 `id` 逐字相等；
 * - `worktreePath`：与行 `path` 归一化（分隔符 / 末尾斜杠 / 大小写）后唯一相等。
 * 解析不到返回 null（调用方保留无参 agents.list 兜底，绝不能据此判任务失败/丢失）。
 *
 * @param {{ runId?: unknown, worktreePath?: unknown }} task
 * @param {Array<{ id?: unknown, path?: unknown }>} [workspaces] workspace.list 行
 * @returns {string|null}
 */
export function resolveAgentTaskWorkspaceId(task, workspaces) {
  if (task === null || typeof task !== 'object') {return null}
  const rows = Array.isArray(workspaces) ? workspaces : []
  if (typeof task.runId === 'string' && task.runId !== '') {
    const byId = rows.find(
      (row) => row !== null && typeof row === 'object' && row.id === task.runId
    )
    if (byId) {return task.runId}
  }
  const path = normalizeWorkspacePath(task.worktreePath)
  if (path === null) {return null}
  const matches = rows.filter(
    (row) => row !== null && typeof row === 'object' && normalizeWorkspacePath(row.path) === path
  )
  // 只有唯一命中才算数：同路径多行（两主机双胞胎）无法确定是哪一份。
  return matches.length === 1 && typeof matches[0].id === 'string' && matches[0].id !== ''
    ? matches[0].id
    : null
}

/** 路径归一化：统一分隔符、去掉末尾斜杠、按大小写不敏感比较（仅用于本文件的匹配）。 */
function normalizeWorkspacePath(value) {
  if (typeof value !== 'string') {return null}
  const normalized = value.trim().replace(/\\/g, '/').replace(/\/+$/, '')
  return normalized === '' ? null : normalized.toLowerCase()
}

export function reconcileAgentDone({ tasks, agents } = {}) {
  const taskList = Array.isArray(tasks) ? tasks : []
  const agentList = Array.isArray(agents) ? agents : []
  const hits = []
  for (const task of taskList) {
    if (task === null || typeof task !== 'object') {continue}
    if (task.status !== 'running') {continue}
    if (typeof task.taskId !== 'string' || task.taskId === '') {continue}
    const keys = []
    if (typeof task.terminalId === 'string' && task.terminalId !== '') {keys.push(task.terminalId)}
    if (typeof task.paneKey === 'string' && task.paneKey !== '') {keys.push(task.paneKey)}
    if (keys.length === 0) {continue} // 无头任务：没有 agent 终端可对账
    for (const agent of agentList) {
      if (agent === null || typeof agent !== 'object' || agent.state !== 'done') {continue}
      if (typeof agent.terminalId !== 'string' || agent.terminalId === '') {continue}
      if (!keys.includes(agent.terminalId)) {continue}
      const stateStartedAt =
        typeof agent.stateStartedAt === 'number' && Number.isFinite(agent.stateStartedAt)
          ? agent.stateStartedAt
          : null
      const hit = {
        taskId: task.taskId,
        terminalId: agent.terminalId,
        state: 'done',
        stateStartedAt
      }
      if (typeof agent.sessionId === 'string' && agent.sessionId !== '')
        {hit.sessionId = agent.sessionId}
      hits.push(hit)
      break // 一个任务命中一个 done 终端即收口，不叠加
    }
  }
  return hits
}
