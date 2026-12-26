/**
 * D16 收口 latch：只接受「本回合已观察到非 done 状态」之后的 done。
 *
 * WHY：宿主在新会话建立后立刻推一次 state=done（会话尚未进入 working 的初始快照），
 * 事件路径把它当成「agent 干完了」，任务在 launched 后秒级被收口成 wait_review；真正
 * 干完时已不是 running，不会再收口一次（T-57/T-51 真机取证）。
 *
 * 口径：
 * - working / blocked / waiting 置位「本回合见过非 done」；done 且未置位 → 不收口（调用方
 *   保持 running，由既有 1800s 超时护栏与自动续跑兜底，本模块不引入定时器/不改 failed）。
 * - 按任务记账，并用 roundId（本回合**开启者**那条 launched 的事件 id，见 agentRoundIdFromEvents）
 *   区分回合：续跑 / 超时自动续跑会追加带 resumed:true 或换终端的 launched，roundId 一变旧 latch
 *   立即失效，防旧回合的 done 误收口。D85：同一终端上的纯 sessionId 补记**不**算新回合——
 *   先前用「最后一条 launched」当 roundId 时，done 处理器自己追加的那条会把本回合已置位的
 *   「见过 working」作废，done 必然被丢弃（真机 151 条 done_ignored / 77 任务，审计 §48.30）。
 *   roundId 本身已把 task + 终端键（launched.paneKey/terminalId）+ sessionId 绑成
 *   一组，与 resolveAgentEventTaskId 的映射同口径；事件里的 paneKey/terminalId/sessionId
 *   只用于审计内容与去重签名。
 * - 同一键组合（taskId + paneKey + terminalId + sessionId）的 done_ignored 审计每进程只报一次。
 * - **D85 第二半**：本进程内存的「见过非 done」位会随 worker 重启丢失，latch 因此开了
 *   `hydrateRound` 这个唯一的重建入口——只从持久面重建「本轮确实观测到过非 done」这一件事
 *   （判据见 roundEvidenceFromPersisted），done 本身与上一轮的证据都不算，D16 不因此削弱。
 *
 * 纯内存判定，无 host/store/定时器耦合；调用方负责把 audit 写进 store。
 */

/** 视为「agent 还在干活」的状态（宿主 agents.list 的 working|blocked|waiting）。 */
export const NON_DONE_AGENT_STATES = Object.freeze(['working', 'blocked', 'waiting'])
const NON_DONE = new Set(NON_DONE_AGENT_STATES)

const nonEmpty = (value) => (typeof value === 'string' && value !== '' ? value : null)

/** launched payload 的终端键：paneKey 优先，退 terminalId，都没有 → null。 @param {unknown} payload */
const terminalKeyOf = (payload) => {
  for (const field of ['paneKey', 'terminalId']) {
    const key = nonEmpty(payload?.[field])
    if (key !== null) {return key}
  }
  return null
}

/**
 * D85：这条 'launched' 是否**开启**一个新回合（`previous` = 时间线里上一条 launched）。
 * 只有两种情况算换回合：
 * (a) `payload.resumed === true`（调度器续跑轮写的锚点标记，见 fleet-scheduler resumeClaimed）；
 * (b) 终端键（paneKey/terminalId）与上一条不同（换终端 = 新起一轮进程）。
 * 纯 sessionId 补记**不翻回合**：captureAgentSessionId / captureHeadlessSessionId 的写法是
 * 「追加一条同 paneKey、只把 sessionId 填上」的新行，若把它当新回合，本回合已置位的
 * 「见过 working」必然作废 → done 永远 no_working_seen（审计 §48.30，真机 151 条）。
 * 两侧任一缺终端键就证明不了「换了终端」——「上一条没 paneKey、补记行才兜底补上」正是这种形状。
 * @param {{ payload?: { resumed?: unknown, paneKey?: unknown, terminalId?: unknown } }|null|undefined} launched
 * @param {{ payload?: { paneKey?: unknown, terminalId?: unknown } }|null|undefined} [previous]
 * @returns {boolean}
 */
export function startsNewRound(launched, previous = null) {
  if (previous === null || previous === undefined) {return true}
  if (launched?.payload?.resumed === true) {return true}
  const current = terminalKeyOf(launched?.payload)
  const before = terminalKeyOf(previous?.payload)
  if (current === null || before === null) {return false}
  return current !== before
}

/**
 * 本回合开启者在时间线里的下标（倒着退过所有「不算新回合」的 launched）。无 launched → -1。
 * @param {Array<{ kind?: string, payload?: object }>|null|undefined} events 时间线（正序）
 * @returns {number}
 */
function roundOpeningIndex(events) {
  const list = Array.isArray(events) ? events : []
  const marks = []
  for (const [index, event] of list.entries()) {
    if (event?.kind === 'launched') {marks.push(index)}
  }
  let cursor = marks.length - 1
  if (cursor < 0) {return -1}
  while (cursor > 0 && !startsNewRound(list[marks[cursor]], list[marks[cursor - 1]])) {cursor -= 1}
  return marks[cursor]
}

/**
 * 本回合的开启者：从最后一条 launched 往回走，只要它相对上一条不算新回合就继续退
 * （= 退过所有 sessionId 补记行）。没有 launched → null。
 * @param {Array<{ kind?: string, payload?: object }>|null|undefined} events 时间线（正序）
 * @returns {{ id?: unknown, payload?: object, at?: unknown }|null}
 */
export function roundOpeningLaunched(events) {
  const index = roundOpeningIndex(events)
  return index === -1 ? null : (Array.isArray(events) ? events : [])[index]
}

/**
 * D16/D85 的「当前回合」标识（worker/main.mjs currentAgentRoundId 的唯一口径）：
 * 取**本回合开启者**那条 launched 的事件 id，不是「最后一条 launched」。
 * 没有事件 id 的替身 store 退回 payload 组合（同一回合同键稳定）。
 * @param {Array<{ kind?: string, id?: unknown, payload?: object, at?: unknown }>|null|undefined} events
 * @returns {string|null}
 */
export function agentRoundIdFromEvents(events) {
  const opening = roundOpeningLaunched(events)
  if (opening === null) {return null}
  const id = opening.id
  if ((typeof id === 'number' && Number.isFinite(id)) || typeof id === 'string') {return `evt:${id}`}
  const payload = opening.payload ?? {}
  return `launched:${payload.runId ?? ''}|${payload.paneKey ?? ''}|${payload.sessionId ?? ''}|${opening.at ?? ''}`
}

/**
 * D85 第二半（重启 hydration）：能证明「本轮 agent 确实动过手」的时间线 kind。
 * 清单按 worker 实际落库的 kind 定（不是宿主上报的 state）：
 * - `headless_output` / `tool_call`：终端流归一化出来的助手正文与工具调用（scheduler.ingestBatch），
 *   以及钩子通道 `agent.tool.before` 落的 tool_call。两类都只可能由 agent 产生。
 * 刻意**不含**：
 * - `headless_result`：它就是 done 本身（is_error 走 error 分支、绕开 latch），计入等于让 D16 白做；
 * - `launched` / `transition`：派发与状态机噪声，queued→running 在会话启动瞬间就已发生；
 * - `intervention` / `note` / `timeout` / `circuit_open`：人或护栏写的，不是 agent 的产出。
 */
export const ROUND_NON_DONE_EVIDENCE_KINDS = Object.freeze(['headless_output', 'tool_call'])
const EVIDENCE_KINDS = new Set(ROUND_NON_DONE_EVIDENCE_KINDS)

/**
 * D85 第二半：从持久面重建「本回合确实观测到过非 done」**这一件事**（纯判据，无 store 耦合）。
 * 三条同时成立才算数，少一条就按「没证据」走（= D16 的保守方向不变）：
 * 1. 时间线里有本回合开启者的 launched（roundId 仍走 agentRoundIdFromEvents，唯一口径）；
 *    调用方传了 roundId 就必须与它一致——两次读取之间翻了回合时宁可不动；
 * 2. 任务行仍 `running`：回合还开着才有重建的意义，已收口 / 已判死的任务重建出来的是旧回合的位；
 * 3. 开启者**之后**存在 ROUND_NON_DONE_EVIDENCE_KINDS 类的行：扫描起点卡在 opened launched 的
 *    下标，所以上一轮的产出与本轮 done 自身都进不了证据集。
 * @param {{ task?: { status?: unknown }|null, events?: Array<{ kind?: string }>|null,
 *   roundId?: unknown }} [persisted]
 * @returns {{ roundId: string|null, sawNonDone: boolean, evidenceKind: string|null,
 *   reason: 'no_round'|'round_mismatch'|'task_not_running'|'no_evidence'|null }}
 */
export function roundEvidenceFromPersisted({
  task = null,
  events = null,
  roundId = undefined
} = {}) {
  const derived = agentRoundIdFromEvents(events)
  if (derived === null)
    {return { roundId: null, sawNonDone: false, evidenceKind: null, reason: 'no_round' }}
  const wanted = typeof roundId === 'string' && roundId !== '' ? roundId : null
  if (roundId !== undefined && wanted !== derived)
    {return { roundId: derived, sawNonDone: false, evidenceKind: null, reason: 'round_mismatch' }}
  if (task?.status !== 'running')
    {return { roundId: derived, sawNonDone: false, evidenceKind: null, reason: 'task_not_running' }}
  const list = Array.isArray(events) ? events : []
  for (let i = roundOpeningIndex(list) + 1; i < list.length; i += 1) {
    const kind = list[i]?.kind
    if (typeof kind === 'string' && EVIDENCE_KINDS.has(kind))
      {return { roundId: derived, sawNonDone: true, evidenceKind: kind, reason: null }}
  }
  return { roundId: derived, sawNonDone: false, evidenceKind: null, reason: 'no_evidence' }
}

/**
 * @typedef {{ decision: 'latch'|'accept_done'|'ignore_done'|'ignore',
 *   audit: { reason: 'no_working_seen', taskId: string, paneKey: string|null,
 *     terminalId: string|null, sessionId: string|null }|null }} DoneLatchVerdict
 */

/**
 * @returns {{ observe: (input?: {
 *   taskId?: unknown, roundId?: unknown, state?: unknown,
 *   paneKey?: unknown, terminalId?: unknown, sessionId?: unknown
 * }) => DoneLatchVerdict,
 *   hydrateRound: (persisted?: {
 *     taskId?: unknown, roundId?: unknown, task?: { status?: unknown }|null,
 *     events?: Array<{ kind?: string }>|null
 *   }) => { seeded: boolean, roundId: string|null, reason: string|null } }}
 *   observe 的 roundId = 当前回合的 launched 事件标识（变更 = 新回合）；其余为事件原始字段。
 *   hydrateRound = D85 重启后从持久面重建「本回合见过非 done」那一位（判据见 roundEvidenceFromPersisted）。
 */
export function createDoneLatch() {
  /** @type {Map<string, { roundId: string|null, keys: Set<string> }>} taskId → 本回合 latch */
  const rounds = new Map()
  /** @type {Set<string>} 已审计过的 done_ignored 键组合（按进程去重） */
  const audited = new Set()

  return {
    /**
     * @param {{ taskId?: unknown, roundId?: unknown, state?: unknown, paneKey?: unknown,
     *   terminalId?: unknown, sessionId?: unknown }} [input]
     * @returns {DoneLatchVerdict}
     */
    observe(input = {}) {
      const taskId = nonEmpty(input.taskId)
      if (taskId === null) {return { decision: 'ignore', audit: null }}
      const roundId =
        typeof input.roundId === 'string' && input.roundId !== '' ? input.roundId : null
      const state = typeof input.state === 'string' ? input.state : null
      const paneKey = nonEmpty(input.paneKey)
      const terminalId = nonEmpty(input.terminalId)
      const sessionId = nonEmpty(input.sessionId)

      if (state !== null && NON_DONE.has(state)) {
        const prev = rounds.get(taskId)
        const entry =
          prev !== undefined && prev.roundId === roundId ? prev : { roundId, keys: new Set() }
        for (const key of [paneKey, terminalId, sessionId]) {if (key !== null) entry.keys.add(key)}
        rounds.set(taskId, entry)
        return { decision: 'latch', audit: null }
      }

      if (state !== 'done') {return { decision: 'ignore', audit: null }}

      const entry = rounds.get(taskId)
      if (entry !== undefined && entry.roundId === roundId) {
        return { decision: 'accept_done', audit: null }
      }

      const signature = [taskId, paneKey ?? '', terminalId ?? '', sessionId ?? ''].join('|')
      if (audited.has(signature)) {return { decision: 'ignore_done', audit: null }}
      audited.add(signature)
      return {
        decision: 'ignore_done',
        audit: { reason: 'no_working_seen', taskId, paneKey, terminalId, sessionId }
      }
    },

    /**
     * D85 第二半：worker 重启后把「本回合见过非 done」那一位从持久面重建回来。
     * `seen` 只在内存，而 dev 模式下写插件目录就会冷启（真机 audit：worker.started 161 /
     * stopped 160），重启后到达的合法 done 必然被判 no_working_seen 丢弃，任务白等一轮超时护栏。
     * 判据单点在 roundEvidenceFromPersisted：这里只接受它给出的 roundId，并且只写**回合身份**，
     * 绝不写 done 本身、也绝不复活上一轮的 latch（内存里已有本回合同时不覆盖已登记的键）。
     * @param {{ taskId?: unknown, roundId?: unknown, task?: { status?: unknown }|null,
     *   events?: Array<{ kind?: string }>|null }} [persisted]
     * @returns {{ seeded: boolean, roundId: string|null,
     *   reason: 'no_round'|'round_mismatch'|'task_not_running'|'no_evidence'|'already'|'no_task_id'|null }}
     */
    hydrateRound(persisted = {}) {
      const taskId = nonEmpty(persisted.taskId)
      const evidence = roundEvidenceFromPersisted(persisted)
      if (taskId === null) {return { seeded: false, roundId: null, reason: 'no_task_id' }}
      if (!evidence.sawNonDone)
        {return { seeded: false, roundId: evidence.roundId, reason: evidence.reason }}
      const prev = rounds.get(taskId)
      if (prev !== undefined && prev.roundId === evidence.roundId)
        {return { seeded: true, roundId: evidence.roundId, reason: 'already' }}
      rounds.set(taskId, { roundId: evidence.roundId, keys: new Set() })
      return { seeded: true, roundId: evidence.roundId, reason: null }
    }
  }
}
