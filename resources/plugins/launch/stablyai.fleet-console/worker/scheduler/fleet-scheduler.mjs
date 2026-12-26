/**
 * fleet 调度器：派发与护栏（PRD 3.1「派发与队列」F-102/F-104 + 3.3「护栏」F-301/F-302/F-303/F-306）。
 *
 * 职责边界：
 * - 只依赖 shared/fleet-store-contract.mjs 定义的 store 方法与 runner-contract.mjs 的 RunnerPort；
 *   store / runner 由宿主注入（测试注入内存 fake，不 import worker/store 的实现文件）。
 * - 认领锁（F-105）由 store.claimNextQueued 的事务性保证；调度器每轮循环至多领一个任务，不自行加锁。
 * - wait_review 交给人工（放行/驳回走 fleet.action，F-403/F-404），调度器不自动处理；
 *   它占用并发名额，计入了派发上限。**代价是 D8**：几条长期无人评审的待评审能把一个项目的名额
 *   占死，同项目 queued 永远领不到，而全局名额看着还很空。占槽是设计，"没人知道被谁挡住"是实现
 *   缺口 → 派发收尾补 queue_starved / queue_starved_cleared 审计（见 starvation.mjs 的 computeStarvation）。
 *   needsYou 不落库，由快照层按 status 推导。
 * - 熔断（F-306 连续失败转人工）在本模块：连败计数从任务时间线事件推导（重启可恢复，内存
 *   不是唯一真相），连续失败 ≥ circuitFailureLimit 后不再自动续跑，转人工记 intervention
 *   'needs_you' + 'circuit_open' 事件 + audit。
 * - 无头底座事件回流（F-203/F-302/F-303）也经 tick：runner 可选实现 pollEvents()（orca-runner
 *   的 terminal.read 轮询 + JSONL 解析），本模块把解析出的事件写时间线、记 usage、迁移状态。
 * - 答复续跑（F-206）与超时轮复用（E6）在派发这一步收口：认领 queued 后先判 planResumeDispatch
 *   （人工 answer/resume 把 paused/failed 拉回 queued、且最后一条 'launched' 带 sessionId → 复用
 *   worktree 与会话；timeout_auto_resume → 只保证复用 worktree，会话锚点在就接回、不在就在原树重开），
 *   命中就走 runner.resume / 带 reuseWorkspaceId 的 launch，未命中/续跑抛错才 launch。人工重试带来的
 *   答复正文（queued transition 的 detail.text）随 text 一并传给 runner；无头底座的 sessionId 由
 *   ingest 从 headless_result 并进 launched（首轮派发拿不到会话 id，不补就永远命中不了续跑判据）。
 *   runner.resume/cancel 此前无任何调用方，本节是 resume 的唯一调用点（cancel 的调用点在 task-actions
 *   的 pause，见 worker/host/task-actions.mjs）。
 * - 收尾指令注入（WP3.2）在派发这一步做：launchClaimed 用 withDispatchWrapUp 产出「带收尾指令的
 *   任务行浅拷贝」交给 runner，runner 的两个底座出口（workspace.create 的 prompt、无头命令行）
 *   再各自幂等地兜一次。**库里的 tasks.prompt 始终是用户原文**，注入只发生在发送时刻；
 *   续跑通道（resume 的 text / opts.answer）不拼——补充文本不是一次交付。
 */

import { promises as nodeFsPromises } from 'node:fs'

import { canTransition } from '../../shared/fleet-core.mjs'
// WP3.2 收尾指令的注入判据与 runner 共用一份纯函数（orca-runner.mjs 的 applyFleetWrapUp，
// 常量取自 hooks/fleet-hooks.mjs）——两处口径必须一致，否则幂等标记对不上。
import {
  applyFleetWrapUp,
  buildHeadlessCommand,
  collectLaunchedPaneKeys,
  DEFAULT_HEADLESS_MODEL,
  DISPATCH_FAILURE_WINDOW_MS,
  EMPTY_SPIN_TICK_THRESHOLD,
  fleetDispatchPromptPath,
  headlessEventKey,
  headlessModelArg,
  isHeadlessAgentKind,
  judgeObservedSession,
  planHeadlessDispatchPrompt,
  removeDispatchPromptFile,
  resolveHeadlessMaxTurns,
  TERMINAL_GONE_TICK_THRESHOLD,
  writeDispatchPromptFile
} from '../host/orca-runner.mjs'
import { lastLaunchedEvent } from '../host/launch-anchor.mjs'
// 纯函数辅助（无 host/store 耦合，见 worker/host/usage.mjs 文件头）：token 差分口径单点放在这里，
// 免得 host 层与调度层各写一份「增量入账」算法。
import { RUNNER_USAGE_UNSUPPORTED, computeUsageCredit } from '../host/usage.mjs'
// D8 饥饿口径的纯函数落在独立模块：observer 也要用，不能让入口模块图静态依赖本文件（D12）。
import { computeStarvation, DEFAULT_PROJECT_LIMIT } from './starvation.mjs'
// 保留再导出，既有从 fleet-scheduler.mjs 取 computeStarvation 的导入方不受影响。
export { computeStarvation } from './starvation.mjs'

/** @typedef {import('../../shared/fleet-core.mjs').TaskStatus} TaskStatus */
/** @typedef {import('../../shared/fleet-store-contract.mjs').TaskRow} TaskRow */
/** @typedef {import('./runner-contract.mjs').RunnerPort} RunnerPort */

/**
 * @typedef {Object} SchedulerConfig
 * @property {number} projectLimit 单项目同时占用名额（在跑 + 待评审）上限，默认 3（F-104）
 * @property {number} globalLimit 全局同时占用名额上限，默认 8
 * @property {number} timeoutSec 墙钟超时秒数；TaskRow.timeoutSec 非 null 时优先生效，默认 1800（F-301）
 * @property {number} autoResumeMax 每任务超时自动续跑上限次数，默认 1；耗尽后第二次超时直接 failed
 * @property {number} circuitFailureLimit 连续失败熔断阈值，默认 3（F-306）；达到后不再自动续跑并转人工
 * @property {number} dispatchFailureWindowMs 派发失败观察窗口（毫秒），默认 60000；0 或负数关闭检测（D22 B / D29）
 * @property {string} headlessModel 无头派发的模型档位，默认 Efficient（经济档）；由 main.mjs 经 FLEET_CONSOLE_HEADLESS_MODEL 解析后透传
 * @property {number} tickIntervalMs start() 未传 intervalMs 时的轮询间隔，默认 5000
 */

/** 默认调度配置；createFleetScheduler 的 config 可逐键覆盖。冻结对象，勿原地改。 */
export const DEFAULT_SCHEDULER_CONFIG = Object.freeze({
  projectLimit: DEFAULT_PROJECT_LIMIT,
  globalLimit: 8,
  timeoutSec: 1800,
  autoResumeMax: 1,
  circuitFailureLimit: 3,
  dispatchFailureWindowMs: DISPATCH_FAILURE_WINDOW_MS,
  headlessModel: DEFAULT_HEADLESS_MODEL,
  tickIntervalMs: 5000
})

/**
 * 计入熔断（F-306）的失败原因：running → failed 的自动收口。
 * timeout_final = 超时护栏最终收口；agent_error = agent 上报 error/failed（AGENT_EVENT_MAP）；
 * launch_failed = 派发即失败（worktree/进程起不来）。人工驳回（reason 'rejected'）不算——
 * 它意味着 agent 产出了可评审的结果，是人工决策点，不是连续失败。
 */
export const CIRCUIT_FAILURE_REASONS = Object.freeze([
  'timeout_final',
  'agent_error',
  'launch_failed'
])

/** 熔断打开时写任务时间线的事件 kind（TaskView.events 可见，protocol 的 kind 为自由字符串）。 */
export const CIRCUIT_EVENT_KIND = 'circuit_open'

/**
 * D69 基线记账的 kind。两条都只放 ref 名/短 sha 与结论，不放任何凭据：
 * - base_suspect：解析出的主线 ≠ 实际 fork 点，基线可疑，变更数字的量级不可信；
 * - base_unresolved：缺省 base 且没解析出任何基线，本轮不写 tasks.base（宁可空，不要坏值）。
 */
export const BASE_SUSPECT_AUDIT_KIND = 'base_suspect'
export const BASE_UNRESOLVED_AUDIT_KIND = 'base_unresolved'
/** 基线可疑同时写进任务时间线：概要/diff 的数字旁边要留一句人话，光有审计字段没人看得见。 */
export const BASE_SUSPECT_EVENT_KIND = 'base_suspect'

/** 干净 rev：去空白后像 sha（7-40 位十六进制）或非选项的短名，否则 null（不猜）。 */
function cleanRef(value) {
  if (typeof value !== 'string') {return null}
  const trimmed = value.trim()
  if (trimmed === '' || trimmed.startsWith('-') || /\s/.test(trimmed)) {return null}
  return trimmed
}

/** 是否为「可直接比较的两个 commit 读数」——分支名与 sha 字面不同不代表 fork 点有问题。 */
function isRevLike(value) {
  return /^[0-9a-f]{7,40}$/i.test(String(value ?? ''))
}

/**
 * 降级审计里的失败原因：runner 没带回解析结果（老实现/替身）与「带回了但没解析出来」要能分开，
 * 否则真机上一句 'ok' 会把「根本没尝试」和「试了但拿不到」混成一件事。
 */
function baseResolveReason(resolution) {
  if (!resolution) {return 'runner-without-resolution'}
  const reason = typeof resolution.reason === 'string' ? resolution.reason : ''
  return reason !== '' && reason !== 'ok' ? reason : 'empty-resolution'
}

/**
 * D83：无头回流事件的**落库幂等键** = `run 归属 | 归一化事件内容散列 | 本行后缀`。
 * - 内容散列取自 orca-runner 的 headlessEventKey（同一份判据：内存去重窗口与库里的唯一索引
 *   必须算同一个键，否则「内存省掉的那条」和「库里拒掉的那条」会是两件事）。
 * - **runId 作前缀是刻意的**：跨轮续跑里内容逐字相同的两条 result 是两条真事件（对照真机 T-18：
 *   三轮 2/2/3，其中两条 turns:2 同会话），只有**同一轮内**的重读才该被拒。
 * - 后缀用来分开同一条归一化事件产出的多行（一条 assistant 同时有正文与多个 tool_use）。
 * runId 取不到（内存替身 store / 收口后才回流）时前缀是 'no-run'：同任务同内容的重复照拒。
 * @param {string|null} runId @param {unknown} event @param {string} [suffix]
 * @returns {string}
 */
export function headlessDedupKey(runId, event, suffix = '') {
  const prefix = typeof runId === 'string' && runId !== '' ? runId : 'no-run'
  return suffix === ''
    ? `${prefix}|${headlessEventKey(event)}`
    : `${prefix}|${headlessEventKey(event)}|${suffix}`
}

/**
 * 连败计数（F-306）：从任务时间线（listEvents，旧→新）倒着数最近的自动失败次数。
 * 以下任一「重置标记」停表（连败窗口终结，计数保持当前值）：一轮跑成（transition 到
 * wait_review/done）；人工决策的失败（transition 到 failed 但 reason 不在
 * CIRCUIT_FAILURE_REASONS，如驳回）。其余 transition（claim/超时暂停/自动续跑/入队）不停表。
 * 纯函数：重启后从落库事件重推，内存不是唯一真相。
 * @param {Array<{ id?: number, kind: string, payload: { to?: string, reason?: string|null }|null, at?: string }|null>} events
 * @returns {number}
 */
export function countConsecutiveFailures(events) {
  let streak = 0
  const list = Array.isArray(events) ? events : []
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const event = list[i]
    if (!event || event.kind !== 'transition') {continue}
    const payload = event.payload ?? {}
    if (payload.to === 'wait_review' || payload.to === 'done') {break}
    if (payload.to === 'failed') {
      if (CIRCUIT_FAILURE_REASONS.includes(payload.reason)) {streak += 1}
      else {break}
    }
  }
  return streak
}

/**
 * 熔断是否已就当前连败窗口通知过（防重复记 needs_you）：倒序扫时间线，
 * 在遇到重置标记前出现 CIRCUIT_EVENT_KIND 事件即已通知。纯函数。
 * @param {Array<{ id?: number, kind: string, payload: { to?: string, reason?: string|null }|null, at?: string }|null>} events
 * @returns {boolean}
 */
export function circuitNotified(events) {
  const list = Array.isArray(events) ? events : []
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const event = list[i]
    if (!event || event.kind === 'transition') {
      if (!event) {continue}
      const payload = event.payload ?? {}
      if (payload.to === 'wait_review' || payload.to === 'done') {return false}
      if (payload.to === 'failed' && !CIRCUIT_FAILURE_REASONS.includes(payload.reason)) {return false}
      continue
    }
    if (event.kind === CIRCUIT_EVENT_KIND) {return true}
  }
  return false
}

/**
 * agent 状态 → store 动作映射表（handleAgentEvent 消费）。
 * key 是 agent 侧上报的 state（含别名），value.to 是目标状态机状态，value.reason 写入 transition meta。
 *
 * | agent state               | 目标状态    | 语义 |
 * | ------------------------- | ----------- | ---- |
 * | 'done'                    | wait_review | agent 跑完一轮，产出待人工评审 |
 * | 'review'                  | wait_review | agent 显式请求评审（'done' 的别名） |
 * | 'working'                 | running     | 纠偏：任务还卡在 queued 时补一次 queued→running |
 * | 'running'                 | running     | 'working' 的别名；已 running 则无动作 |
 * | 'waiting' / 'needs_input' | paused      | agent 提问等用户；needsYou 由快照层从 paused 推导 |
 * | 'error' / 'failed'        | failed      | agent 报错收口 |
 * | 'cancelled'               | failed      | 宿主侧取消结束（D17：与报错区分 reason 后同样终态复用 failed） |
 * | 其它                      | （忽略）    | 未知状态不动作 |
 *
 * 迁移非法（陈旧/乱序事件、竞态）时忽略该事件，由观察者层的快照校正兜底。
 */
export const AGENT_EVENT_MAP = Object.freeze({
  done: { to: 'wait_review', reason: 'agent_done' },
  review: { to: 'wait_review', reason: 'agent_review_ready' },
  working: { to: 'running', reason: 'agent_working' },
  running: { to: 'running', reason: 'agent_working' },
  waiting: { to: 'paused', reason: 'agent_waiting_input' },
  needs_input: { to: 'paused', reason: 'agent_waiting_input' },
  error: { to: 'failed', reason: 'agent_error' },
  failed: { to: 'failed', reason: 'agent_error' },
  cancelled: { to: 'failed', reason: 'agent_cancelled' }
})

const defaultClock = () => Date.now()
const MAX_DISPATCH_PER_TICK = 1000
/** headless_output 事件 text 截断长度（对齐 observer EVENT_VIEW_TEXT_MAX ≤512 口径；本模块本地常量，不 import host 层）。 */
const HEADLESS_EVENT_TEXT_MAX = 512
/** 单条 assistant 事件最多落几条 tool_call（并行工具调用极少超过这个数，超出即视为异常洪流）。 */
const HEADLESS_EVENT_TOOLCALL_MAX = 32
/**
 * 「派发丢失」孤儿行的宽限期：running 且已 startedAt，但本 run 时间线里没有任何 launched 事件，
 * 超过这个时长就快速收口成 failed，而不是等 timeoutSec（默认 1800s）。
 * WHY 120s：一次正常派发的 host 调用（workspace.create + terminal.create + 回查 workspace.list）
 * 真机实测在秒级到十几秒（T-11 从认领到 launched 约 16s），120s 足够覆盖慢宿主；而 worker 被回收时
 * 在途 await 直接消失，永远不会自己补上 launched——这条缝只能靠快速判定，不能靠 30 分钟护栏。
 */
export const LAUNCH_ORPHAN_GRACE_MS = 120_000

/** 超时护栏自动续跑的入队 reason（分流闸里唯一「复用树、但不承诺复用会话」的来源）。 */
const AUTO_RESUME_QUEUE_REASON = 'timeout_auto_resume'

/**
 * 「认领后复用既有工作树」来源的入队 reason 集合（F-206 × E6/决议 28·29②）。
 * 调度器据此决定认领后走复用通道（runner.resume / 同树重开），而不是重新 launch 让宿主建一棵新树。
 *
 * | reason | 来源 | 复用什么 | 答复正文在哪 |
 * | --- | --- | --- | --- |
 * | 'approved' | fleet.action approve（pending_approval→queued） | 不复用——首次派发，时间线里没有 launched | — |
 * | 'answered' | fleet.action answer（paused→queued，文本已 terminal.sendText 注入旧终端） | 工作树 + 会话 | 不在 transition 里（再注入一遍 agent 会收到两条同样的消息） |
 * | 'resumed_by_user' | fleet.action resume（paused→queued；failed→queued 人工重试） | 工作树 + 会话 | 人工重试落 `payload.detail.text`（旧终端已死，没有 sendText 通道） |
 * | 'timeout_auto_resume' | 超时护栏自动续跑（本模块） | **只承诺工作树**（E6）：有会话锚点就接回，没有就在原树重开一轮 | 没有——调度器补 AUTO_RESUME_CONTINUE_TEXT |
 *
 * E6 改的是**手段**，不是目的。旧注释「新 run 拿干净的墙钟/turn 计数」这个诉求仍然成立，
 * 但旧实现靠「另起一棵 `-N` 后缀新工作树」来拿到它——代价是 setTaskWorktree 把库里唯一的树指针
 * 原地刷成新树、原树的未提交改动没人带走也没人清理，直接烂在那里。现在两件事拆开：
 * **工作树复用（run 不复用）**——新一轮仍是新的 run_id、新的墙钟起点、新的 --max-turns 回合预算，
 * resumedCount 语义不变。别把「复用工作树」读成「复用 run」。
 *
 * 集合外的 reason（含 null：内存桩/旧 fake 的 transition 不带 reason）一律按首次派发 launch 处理。
 */
export const RESUME_QUEUE_REASONS = Object.freeze([
  'answered',
  'resumed_by_user',
  AUTO_RESUME_QUEUE_REASON
])

/**
 * 超时自动续跑轮的新一轮输入（只在会话锚点接得上、走 runner.resume 时用）。
 * WHY 不重发任务 prompt：会话里已经有完整 brief，再塞一遍只是白吃 D15 的命令行预算；
 * 这一轮要的是「接着上次没写完的地方收口」，而原工作树的未提交改动就在那棵树里原地接着写。
 */
export const AUTO_RESUME_CONTINUE_TEXT =
  '上一轮因墙钟超时被中断（未提交改动仍在原工作树里，既没有 stash 也没有丢弃）。' +
  '请从中断处继续完成本任务：先核对工作树现状，再按 brief 的交付要求分段提交并收口。'

/**
 * 判断一次认领该走复用还是新建（F-206 续跑判据 × E6 超时轮复用，纯函数）。
 * 1. 时间线里**最后一条**把任务送进 queued 的 transition 事件，reason ∈ RESUME_QUEUE_REASONS；
 *    否则返回 null（按普通派发 launch）。
 * 2. 会话锚点（最后一条 'launched' 的 sessionId）只在**人工续跑**时是硬条件：
 *    runner.resume 读的就是这条 launched，缺 sessionId 必然抛错，判据与 runner 保持同源。
 *    **超时自动续跑（auto）不看会话锚点，看 workspaceId**——工作树在就复用；
 *    锚点缺失只降级成「原树重开一轮」（launchClaimed 带 reuseWorkspaceId），绝不另建一棵树。
 *    无头首轮 launch 的 sessionId 恒 null（orca-runner.mjs launchHeadless），真 id 要等
 *    headless_result 事件回流才补得上——按旧口径判定，超时轮（往往正是没跑到 result 的那一轮）
 *    永远取不到锚点，白改。
 * 返回值再带 `text`：那条入队 transition 的 `payload.detail.text`（failed→queued 人工重试带来的
 * 答复正文，交给 runner 当续跑的新一轮输入）。缺省/空串/脏 detail → null，绝不合成空字符串——
 * 无头底座会把 text 直接拼进命令行，空串等于给 agent 发一条空消息。
 * @param {Array<{ kind: string, payload: { to?: string, reason?: string|null, sessionId?: string|null, sessionLost?: boolean|null, runId?: string|null, paneKey?: string|null, detail?: { text?: unknown }|null }|null }>|null|undefined} events
 * @returns {{ sessionId: string, workspaceId: string|null, paneKey: string|null, text: string|null }|{ sessionId: string|null, workspaceId: string, paneKey: string|null, text: string|null, auto: true }|null}
 */
export function planResumeDispatch(events) {
  const list = Array.isArray(events) ? events : []
  let lastQueueReason = null
  let queueText = null
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const event = list[i]
    if (event?.kind !== 'transition') {continue}
    if (event.payload?.to !== 'queued') {continue}
    lastQueueReason = event.payload.reason ?? null
    const detail = event.payload.detail
    const text = detail && typeof detail === 'object' ? detail.text : null
    queueText = typeof text === 'string' && text !== '' ? text : null
    break
  }
  if (lastQueueReason === null || !RESUME_QUEUE_REASONS.includes(lastQueueReason)) {return null}
  const auto = lastQueueReason === AUTO_RESUME_QUEUE_REASON
  const anchor = lastLaunchedEvent(list)
  const payload = anchor?.payload ?? null
  // D84：被标过「这轮续跑没接上原会话」的 launched 绝不能当会话锚点——拿尸体的会话 id 再续一次
  // 只会再烧一个槽位。人工路按「无锚点」返回 null（退回首轮 launch 的干净会话）；
  // 超时路只弃掉会话，树照旧复用（E6：换树才是真代价）。
  const lostSession = payload?.sessionLost === true
  const sessionId =
    !lostSession && typeof payload?.sessionId === 'string' && payload.sessionId !== ''
      ? payload.sessionId
      : null
  const workspaceId = typeof payload?.runId === 'string' ? payload.runId : null
  const paneKey = typeof payload?.paneKey === 'string' ? payload.paneKey : null
  if (auto) {
    // 时间线里没有带 workspace 的 launched（首轮派发没落库/老库形状）→ 无树可复用，交回 launch。
    if (workspaceId === null || workspaceId === '') {return null}
    return { sessionId, workspaceId, paneKey, text: queueText, auto: true }
  }
  if (sessionId === null) {return null}
  return { sessionId, workspaceId, paneKey, text: queueText }
}

/**
 * # D8 并发饿死可见性（queue_starved）
 *
 * 占槽语义本身是设计：`wait_review` 不处理就该压住该项目的并发（名额 = running + wait_review，
 * queued 不占）。真机翻车的是**这件事没人知道**：3 条挂了一整夜的待评审把项目名额占满，同项目
 * 5 条 queued 永远领不到 claimNextQueued，而全局只用了 5/8——瓶颈完全在项目级，调度器却只在
 * **全局**到顶时什么都不记（PRD F-104 并发 + F-5xx「异常要让人看见」）。
 *
 * 本节只做「把已经存在的事实说出来」，不改任何派发判定：
 * - 判定条件（与 store.claimNextQueued 的放行口径逐字对齐，见 fleet-store.mjs 的 SLOT_STATUSES）：
 *   某项目 `blockedCount > 0`（有 queued 在等）**且** `holders.length >= projectLimit`（名额被占满）
 *   → 该项目处于饥饿。注意这不是「项目 queued 多」：queued 不占名额，队再多也排得进去。
 * - **一段饥饿只记一条**：去重键 `starve.seen`（store KV 里的 projectId JSON 数组，写法对齐
 *   worker/surface/notifications.mjs 的 `notify.seen`）。store 没有 kvGet/kvSet（内存替身/旧宿主）
 *   就退化成实例内内存集合，语义不变，只是重启后会重新记一条——比漏记好。
 * - 名额释放（评审放行/任务收口）后记 `queue_starved_cleared {projectId}` 并从去重键摘掉，
 *   同项目再饿一次能重新记（这是"每段饥饿一条"而不是"每个项目一辈子一条"的意义）。
 * - 容错语义与派发侧一致：占槽明细读不到就**本轮什么都不记**（尤其不能误记 cleared），
 *   appendAudit 抛错也只吞不抛——记账失败绝不能影响派发本身。
 */
export const STARVE_SEEN_KV_KEY = 'starve.seen'

/** 饥饿开始/结束的 audit kind（audit 表 append-only，F-406 的 listAudits 读得到）。 */
export const QUEUE_STARVED_AUDIT_KIND = 'queue_starved'
export const QUEUE_STARVED_CLEARED_AUDIT_KIND = 'queue_starved_cleared'

/** D22 B：派发失败（CLI 立即报错 / 命令被拆碎后未起来）的 audit kind。 */
export const DISPATCH_FAILURE_AUDIT_KIND = 'task.dispatch_failed'

/**
 * D84：无头终端连续读不到（runner.pollGoneTerminals 的判死候选）被收口成 failed 的 audit kind
 * 与 transition reason。阈值本身是 runner 侧的 tick 常量（TERMINAL_GONE_TICK_THRESHOLD，
 * 默认 6 个 tick ≈ 默认 5s tick 下的 30 秒），调度器只负责把候选落成状态与证据。
 * 与墙钟护栏（F-301，`TaskRow.timeoutSec ?? cfg.timeoutSec`，真机 T-126 那行 2700s）的先后关系：
 * 本判据总在墙钟之前触发（分钟级 vs 45 分钟），且**不**改动墙钟逻辑——任务已迁 failed 后
 * enforceTimeouts 的 running 过滤自然跳过它。它也不进 CIRCUIT_FAILURE_REASONS（同 dispatch_failed：
 * 基础设施死亡不该算进 agent 的连败熔断），代价是这样一条 transition 会**断开**连败窗口——
 * 与 dispatch_failed 一样是既有口径，不在此另立规则。
 */
export const TERMINAL_GONE_AUDIT_KIND = 'terminal_gone'
export const TERMINAL_GONE_REASON = 'terminal_gone'

/**
 * D84 可见性（审计 §48.31 三）：「终端在、读得通、但这一轮什么都没吐」的空转收口。
 * 与 terminal_gone 是**两条不同判据**：terminal_gone 要求 `terminal.read` 抛错（终端没了/读不通），
 * 真机 T-135 第二轮恰恰相反——终端活着、进程 97ms 就干净退出、缓冲区一个字没有，terminal_gone
 * 永不命中，而墙钟还要 45 分钟（2700s）。本判据以 tick 计（runner 侧
 * EMPTY_SPIN_TICK_THRESHOLD，默认 6 tick ≈ 5s tick 下 30 秒），**必然先于墙钟**报出来。
 * 处置口径与 terminal_gone 逐字对齐：迁 failed（reason 'empty_spin'）+ audit + needs_you +
 * 关终端/删提示词文件；不进 CIRCUIT_FAILURE_REASONS（进程空转不是 agent 跑失败）。
 */
export const EMPTY_SPIN_AUDIT_KIND = 'empty_spin'
export const EMPTY_SPIN_REASON = 'empty_spin'

/** D22c：提示词文件通道正常投递（只记路径与字符数，不落正文）。 */
export const PROMPT_FILE_AUDIT_KIND = 'prompt.dispatch_file'

/** D22c：提示词文件写入失败、退回内联引用时记一条（正常路径不产生）。 */
export const PROMPT_FILE_FALLBACK_AUDIT_KIND = 'prompt.file_fallback'

/**
 * 把任务行按项目归并成占槽明细（与 fleet-store.mjs 的 listSlotOccupancy 同形状）。
 * 仅作降级通道：store 没实现 listSlotOccupancy 时（worker/main.mjs 的内存替身、旧宿主）由
 * listTasks() 的行现算，口径完全一致。纯函数。
 * @param {Array<{ id: string, title?: string, status: string, projectId?: string, updatedAt?: string|null, createdAt?: string|null }>|null} rows
 * @returns {Array<{ projectId: string, holders: Array<{ taskId: string, status: string, updatedAt: string|null, title: string }>, blockedCount: number, oldestQueuedAt: string|null }>}
 */
export function deriveSlotOccupancy(rows) {
  /** @type {Map<string, any>} */
  const byProject = new Map()
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row.id !== 'string') {continue}
    const isHolder = row.status === 'running' || row.status === 'wait_review'
    if (!isHolder && row.status !== 'queued') {continue}
    const projectId = typeof row.projectId === 'string' ? row.projectId : 'default'
    let entry = byProject.get(projectId)
    if (!entry) {
      entry = { projectId, holders: [], blockedCount: 0, oldestQueuedAt: null }
      byProject.set(projectId, entry)
    }
    if (!isHolder) {
      entry.blockedCount += 1
      const at = row.updatedAt ?? row.createdAt ?? null
      if (typeof at === 'string' && (entry.oldestQueuedAt === null || at < entry.oldestQueuedAt)) {
        entry.oldestQueuedAt = at
      }
      continue
    }
    entry.holders.push({
      taskId: row.id,
      status: row.status,
      updatedAt: row.updatedAt ?? null,
      title: typeof row.title === 'string' ? row.title : ''
    })
  }
  // 挂得最久的排最前（看板「最长 X 小时」直接取首条）；同值按 taskId 兜底保证确定性。
  for (const entry of byProject.values()) {
    entry.holders.sort((a, b) =>
      String(a.updatedAt ?? '') < String(b.updatedAt ?? '')
        ? -1
        : String(a.updatedAt ?? '') > String(b.updatedAt ?? '')
          ? 1
          : a.taskId < b.taskId
            ? -1
            : a.taskId > b.taskId
              ? 1
              : 0
    )
  }
  return [...byProject.values()].sort((a, b) =>
    a.projectId < b.projectId ? -1 : a.projectId > b.projectId ? 1 : 0
  )
}

/**
 * 创建调度器。
 *
 * tick 算法（每次调用顺序执行）：
 * 0. 无头事件回流（F-203/F-302/F-303）：runner.pollEvents?.() 收 terminal JSONL 解析出的事件 →
 *    写时间线（headless_output / headless_result）、累计 usage、把 headless_result.sessionId
 *    并进最后一条 launched（F-206 续跑判据的前置，见 captureHeadlessSessionId）、result →
 *    wait_review/failed 迁移。
 * 0b. TUI usage 回流（F-303）：runner.pollUsage?.() 拿 agent.listSessions 反查到的会话累计
 *    tokens → 与 store.getUsage().tokens 做差分后 updateUsage 增量入账；通道不支持时记一次
 *    audit usage.tui_unavailable。
 * 1. 超时护栏（F-301）：扫描 status='running' 且 clock() - startedAt > timeoutSec*1000 的任务
 *    （timeoutSec 取 TaskRow.timeoutSec ?? config.timeoutSec）：
 *    - 熔断未开且 resumedCount < autoResumeMax：bumpResumedCount → appendEvent('timeout') →
 *      running→paused，随即 paused→queued 完成自动续跑（护栏：仅一次）。回到 queued 的任务由
 *      本轮随后的派发循环重新 claim，runner 再次 launch（claim 时 startedAt 刷新，计时归零）。
 *    - 否则（含熔断已开，F-306）：running→failed（reason: 'timeout_final'）→
 *      appendEvent('timeout_final') → appendAudit → 熔断记账。
 * 2. 补位派发：循环——store.countActive()（全局占用）< globalLimit 且
 *    claimNextQueued({ projectLimit, globalLimit }) 领到任务就 runner.launch；
 *    成功则把 runner 回查到的 worktree 元数据落库（store.setTaskWorktree 可选方法，缺则跳过）
 *    + appendEvent('launched', { runId, paneKey, sessionId?, branch?, worktreeName?, worktreePath? },
 *      { runId: <store 当前未收口 run> })（run 归属见 F-601/currentRunId）+ appendAudit('launch')；
 *    launch 抛错则 transitionTask(id, 'failed', { reason: 'launch_failed', detail }) +
 *    appendAudit('launch_failed') + 熔断记账，然后继续补位。
 *    续跑分岔（F-206）：认领到的任务若命中 planResumeDispatch（答复/人工续跑入队 + 最后一条
 *    launched 带 sessionId），先走 runner.resume 复用同一 worktree 与会话，成功记
 *    appendEvent('launched', { runId, paneKey, sessionId }) + appendAudit('resume') +
 *    summary.resumed；resume 抛错（含无头底座、宿主拒绝）记 appendAudit('resume_fallback_launch')
 *    并**回落到同一轮的 launch 路径**，不让任务卡在 running 空转。
 * 2b. 饿死可见性（D8，见 starvation.mjs 的 computeStarvation）：派发循环收尾时按项目占槽明细记
 *    audit 'queue_starved'（一段饥饿只记一次，去重键 kv `starve.seen`）/ 'queue_starved_cleared'。
 *    纯记账，不参与任何派发判定，读不到明细就整轮跳过。
 * 3. 熔断（F-306）：连败数从任务时间线推导（countConsecutiveFailures，重启可恢复）；
 *    达到 circuitFailureLimit 的任务不再自动续跑，并记 intervention 'needs_you' +
 *    'circuit_open' 事件 + audit（noteFailureSafe）。成功一轮（wait_review）或人工驳回
 *    即终结连败窗口。
 *
 * 注意：派发预检用 store.countActive()，但名额上限的最终裁决是 claimNextQueued 的事务性
 * 在跑数检查（F-105）。契约字面 ACTIVE_STATUSES 含 queued；若 store 的 countActive 把排队
 * 任务计入（sqlite 版即如此），预检到顶时仍会试领一次兜底，避免等待派发的长队列被预检
 * 永久饿死（排队任务本身就是派发对象，不该算作占用）。
 *
 * @param {Object} deps
 * @param {import('../../shared/fleet-store-contract.mjs').FleetStoreContract} deps.store 契约方法集合（内存 fake 或 sqlite 实现）
 * @param {RunnerPort} deps.runner 执行器端口（host 桥实现）
 * @param {() => number} [deps.clock] 毫秒时钟，超时基准；默认 () => Date.now()
 * @param {Partial<SchedulerConfig>} [deps.config] 覆盖 DEFAULT_SCHEDULER_CONFIG 的键
 * @param {{ mkdir: Function, writeFile: Function, unlink: Function }} [deps.fs] D22c 提示词文件通道的
 *   fs（默认 node:fs/promises；单测注入以断言写入/删除与模拟写失败）
 * @param {{ maybeSalvageOnTurnExhaustion: (task: object, evidence: unknown) => Promise<object> }|null}
 *   [deps.autoSalvage] T-149 回合耗尽自动抢救端口（host/auto-salvage.mjs 的实现）。缺省 null 即完全不启用
 *   （调度器不许因为没接线就自己 spawn git）；接线后只在 failed 收口**之后**被叫到，且永不参与状态迁移。
 * @returns {{
 *   tick(): Promise<{ ingested: number, launched: number, resumed: number, launchFailed: number, timeoutResumed: number, timeoutFailed: number, usageIngested: number }>,
 *   start(intervalMs?: number): void,
 *   stop(): void,
 *   handleAgentEvent(event: { taskId: string, state: string, payload?: object }): Promise<boolean>,
 *   ingestTaskEvents(taskId: string): Promise<boolean>,
 *   ingestHeadlessResult(taskId: string, resultEvent: unknown): Promise<boolean>,
 *   dispose(): void
 * }}
 */
export function createFleetScheduler({
  store,
  runner,
  clock,
  config,
  fs,
  autoSalvage = null
} = {}) {
  if (!store || typeof store.claimNextQueued !== 'function') {
    throw new TypeError('createFleetScheduler: 需要实现 fleet-store 契约的 store')
  }
  if (!runner || typeof runner.launch !== 'function') {
    throw new TypeError(
      'createFleetScheduler: 需要实现 RunnerPort 的 runner（launch/resume/cancel）'
    )
  }
  const cfg = { ...DEFAULT_SCHEDULER_CONFIG, ...config }
  const now = typeof clock === 'function' ? clock : defaultClock
  // D22c 提示词文件通道的 fs（默认 node:fs/promises；单测可注入以便断言写入/删除与模拟失败）。
  const fsDeps = fs ?? nodeFsPromises

  let timer = null
  let ticking = false
  let disposed = false
  /** TUI usage 通道不可用的 audit 是否已记过（宿主永久不支持时只记一次，不每 tick 刷）。 */
  let usageChannelNoted = false
  /**
   * 已记过 queue_starved 的项目（D8）。KV 可用时落 `starve.seen` 持久化（重启不重复刷屏），
   * 不可用/读写失败就退化为这个内存集合（starveKvUsable 置 false 后不再尝试，避免每 tick 撞墙）。
   */
  let starveSeen = new Set()
  let starveSeenLoaded = false
  let starveKvUsable = typeof store.kvGet === 'function' && typeof store.kvSet === 'function'

  /**
   * 占槽明细（D8 的只读事实源）。读不到返回 null（调用方本轮跳过，宁可不记也不误记 cleared）。
   * 首选 store.listSlotOccupancy（sqlite 版一条 SQL 搞定），缺该方法的替身退回 listTasks 现算。
   * @returns {Promise<ReturnType<typeof deriveSlotOccupancy>|null>}
   */
  async function readOccupancy() {
    if (typeof store.listSlotOccupancy === 'function') {
      try {
        const rows = await store.listSlotOccupancy()
        if (Array.isArray(rows)) {return rows}
      } catch {
        // 落到 listTasks 再试一次。
      }
    }
    if (typeof store.listTasks !== 'function') {return null}
    try {
      return deriveSlotOccupancy(await store.listTasks())
    } catch {
      return null
    }
  }

  /** 去重键懒加载：只在首轮读一次 KV；读失败即认定 KV 通道不可用（此后纯内存）。 */
  async function loadStarveSeen() {
    if (starveSeenLoaded || !starveKvUsable) {return}
    try {
      const raw = await store.kvGet(STARVE_SEEN_KV_KEY)
      starveSeen = new Set(
        Array.isArray(raw) ? raw.filter((id) => typeof id === 'string' && id !== '') : []
      )
      starveSeenLoaded = true
    } catch {
      starveKvUsable = false
    }
  }

  /** 去重键落盘（仅在集合有增删时调用）；写失败降级为内存去重。 */
  async function saveStarveSeen() {
    if (!starveKvUsable) {return}
    try {
      await store.kvSet(STARVE_SEEN_KV_KEY, [...starveSeen])
    } catch {
      starveKvUsable = false
    }
  }

  /**
   * 补位派发收尾：把「谁被谁挡住、挡了多久」落成审计（一段饥饿一条，释放记 cleared）。
   * 整段尽力而为——明细读不到就整轮跳过，单条审计写失败只吞不抛，派发结果不受记账影响。
   */
  async function noteQueueStarvation() {
    if (typeof store.appendAudit !== 'function') {return}
    const occupancy = await readOccupancy()
    if (occupancy === null) {return}
    await loadStarveSeen()
    const starved = computeStarvation(occupancy, { projectLimit: cfg.projectLimit, nowMs: now() })
    const starvedIds = new Set(starved.map((entry) => entry.projectId))
    let changed = false
    for (const entry of starved) {
      if (starveSeen.has(entry.projectId)) {continue}
      starveSeen.add(entry.projectId)
      changed = true
      try {
        await store.appendAudit(QUEUE_STARVED_AUDIT_KIND, {
          projectId: entry.projectId,
          projectLimit: entry.projectLimit,
          blockedCount: entry.blockedCount,
          oldestQueuedAt: entry.oldestQueuedAt,
          // 审计不带 title（看板才有展示需求；audit 表是给人读原始事实的，字段按契约收窄）。
          holders: entry.holders.map((holder) => ({
            taskId: holder.taskId,
            status: holder.status,
            ageSec: holder.ageSec
          }))
        })
      } catch {
        // 记账失败不影响派发。
      }
    }
    for (const projectId of [...starveSeen]) {
      if (starvedIds.has(projectId)) {continue}
      starveSeen.delete(projectId)
      changed = true
      try {
        await store.appendAudit(QUEUE_STARVED_CLEARED_AUDIT_KIND, { projectId })
      } catch {
        // 同上。
      }
    }
    if (changed) {await saveStarveSeen()}
  }

  /**
   * 手动跑一轮：先收无头事件回流与 TUI usage 差分（tick 0/0b），再护栏（派发失败 / D84 终端失联 /
   * D84 空转零产出 / 墙钟超时），再补位派发，返回本轮动作计数。
   * 上一轮 tick 未结束时再次调用直接跳过（返回全 0），避免慢 store 下的重入双派发。
   */
  async function tick() {
    if (ticking) {
      return {
        ingested: 0,
        launched: 0,
        resumed: 0,
        launchFailed: 0,
        timeoutResumed: 0,
        timeoutFailed: 0,
        dispatchFailed: 0,
        terminalGone: 0,
        emptySpin: 0,
        usageIngested: 0
      }
    }
    ticking = true
    try {
      const summary = {
        ingested: 0,
        launched: 0,
        resumed: 0,
        launchFailed: 0,
        timeoutResumed: 0,
        timeoutFailed: 0,
        dispatchFailed: 0,
        terminalGone: 0,
        emptySpin: 0,
        usageIngested: 0
      }
      await ingestRunnerEvents(summary)
      await detectDispatchFailures(summary)
      await detectGoneTerminals(summary) // D84：必须在 pollEvents 之后（连续失败计数在那里累加）。
      await detectEmptySpins(summary) // D84 可见性：同上，零产出 tick 数在 pollEvents 累加。
      await ingestTuiUsage(summary)
      await enforceTimeouts(summary)
      await reapLaunchOrphans()
      await dispatch(summary)
      return summary
    } finally {
      ticking = false
    }
  }

  /**
   * 无头底座事件回流（F-203/F-302/F-303）：runner 可选实现 pollEvents()（orca-runner 的
   * terminal.read 轮询 + JSONL 解析），本函数消费其归一化事件：
   * - assistant 文本 → appendEvent('headless_output', { text })（时间线可见，截到 512 字）；
   * - assistant 的 tool_use 块 → appendEvent('tool_call', { tool, toolUseId })（F-601 归一化四类之一）；
   * - result → updateUsage({ turns: num_turns, tokens: usage 求和 })（累计口径）+
   *   appendEvent('headless_result', …，含 D19 的 subtype/terminal_reason/error_code/errors) +
   *   状态迁移（isError ? failed : wait_review，走 handleAgentEvent 的映射）；失败迁移会顺路走
   *   熔断计数（noteFailureSafe）。
   * 尽力而为：pollEvents 抛错或 store 写失败都吞掉，不阻断本轮护栏与派发。
   */
  async function ingestRunnerEvents(summary) {
    if (typeof runner.pollEvents !== 'function') {return}
    let batches
    try {
      batches = await runner.pollEvents()
    } catch {
      return
    }
    for (const batch of Array.isArray(batches) ? batches : []) {
      const taskId = batch?.taskId
      if (typeof taskId !== 'string') {continue}
      await ingestBatch(taskId, batch?.events, summary, { settle: true })
    }
  }

  /**
   * D24：收口前针对单个 taskId 补一次 ingest（不依赖 tick 与 running 状态过滤）。
   *
   * 真机停摆根因：pollEvents 只遍历 running 任务，而宿主的 done 事件会在下一次 tick 之前把任务
   * 迁到 wait_review——result 行落盘之后永远不会再被 tick 扫到。这里在 done 迁状态**之前**由
   * worker/main.mjs 主动调一次，直接读该任务终端尾部，把能解析出的事件（含 result 行）入账。
   *
   * **不做状态迁移**：收口仍由 main 的 done 路径按取证结果决定（main 会读这里刚落下的
   * headless_result 判错误/成功），避免 ingest 抢先把任务迁到 wait_review/failed 造成二次迁移，
   * 也避免任务离开 running 后探针判不出来。尽力而为：runner 无 pollTaskEvents / 读取/写失败都吞掉。
   * @param {string} taskId
   * @returns {Promise<boolean>} true = 至少入账了一条事件
   */
  async function ingestTaskEvents(taskId) {
    if (typeof runner.pollTaskEvents !== 'function') {return false}
    let batch
    try {
      batch = await runner.pollTaskEvents(taskId)
    } catch {
      return false
    }
    const events = Array.isArray(batch?.events) ? batch.events : []
    if (events.length === 0) {return false}
    const summary = { ingested: 0 }
    await ingestBatch(taskId, events, summary, { settle: false })
    return summary.ingested > 0
  }

  /**
   * F-725：把**收口探针从终端尾部读到的那一条 result** 补进时间线。
   *
   * 真机 T-165 的形状：done 比 tick 早，`ingestTaskEvents` 那套解析器（`parseHeadlessTerminalLines`
   * 带 pending/seen 状态）没吐出 result，而探针（`judgeHeadlessResultTail` 只看尾部）读到了——
   * 探针此前把这个结论丢在地上，于是该回合的 turns/tokens 永远为 null。
   *
   * 这里**不新开记账口径**：入参就是归一化 result 事件，直接喂给 `ingestBatch`，与 tick 路径共用
   * 同一段「先落事件（appendEvent + dedupKey）→ 后记账（creditRunUsage 本轮高水位）→ 补会话锚点
   * （captureHeadlessSessionId）」（D83）。`settle:false` 只入账不迁移——收口仍由 main 按取证结果定。
   * 幂等天然继承：同一行再被 pollEvents / ingestTaskEvents 读到，撞 dedup_key 即被吞，不重复入账。
   * 尽力而为：形状不合（不是 kind:'result'）、store 写失败一律返回 false，绝不把调用方的收口卡住。
   * @param {string} taskId
   * @param {unknown} resultEvent 归一化 result 事件（judgeHeadlessResultTail 的 verdict.result）
   * @returns {Promise<boolean>} true = 本次真实入账了新行（撞键的重复行为 false）
   */
  async function ingestHeadlessResult(taskId, resultEvent) {
    if (resultEvent?.kind !== 'result') {return false}
    const summary = { ingested: 0 }
    await ingestBatch(taskId, [resultEvent], summary, { settle: false })
    return summary.ingested > 0
  }

  /**
   * 单批归一化事件 → 时间线（tick 的 ingestRunnerEvents 与收口前的 ingestTaskEvents 共用）。
   * settle=true 时 result 会顺带走 handleAgentEvent 迁移状态（tick 路径的既有行为）；
   * settle=false 只入账不迁移（收口前那次 ingest，迁移交给 main）。
   *
   * D83：每条都带 `dedupKey` 落库（键的构成见 headlessDedupKey）。terminal.read 无游标，同一批
   * 终端输出会被下一轮重读，收口前 main 还要补读一次；没有幂等键时每次重读就多一条行、
   * 多一次用量。撞键的行返回 `deduped: true` → 跳过入账与补记，**收口照走**（重复行不代表
   * 任务已经收口，状态迁移的触发条件不能跟着变）。
   * @param {string} taskId
   * @param {unknown[]} events
   * @param {{ ingested: number }} summary
   * @param {{ settle: boolean }} opts
   */
  async function ingestBatch(taskId, events, summary, { settle }) {
    // 无头产出事件也归到当前 run（F-601）：这批事件全部发生在 result 收口之前，run 还开着，
    // 所以一次读取整批复用。不盖章的话 fleet.why 按 runId 收窄会恰好丢掉 agent 的真实输出。
    const openRunId = await currentRunId(taskId)
    for (const event of Array.isArray(events) ? events : []) {
      try {
        if (event?.kind === 'assistant') {
          const text =
            typeof event.text === 'string' ? event.text.slice(0, HEADLESS_EVENT_TEXT_MAX) : ''
          if (text !== '') {
            const written = await store.appendEvent(
              taskId,
              'headless_output',
              { text },
              {
                runId: openRunId,
                source: 'agent',
                dedupKey: headlessDedupKey(openRunId, event, 'out')
              }
            )
            if (!written?.deduped) {summary.ingested += 1}
          }
          // F-601：tool_use 块逐条落成 tool_call 事件（同一条 assistant 可以同时有文本与工具调用）。
          const toolCalls = Array.isArray(event.toolCalls) ? event.toolCalls : []
          for (const [i, call] of toolCalls.slice(0, HEADLESS_EVENT_TOOLCALL_MAX).entries()) {
            const tool = typeof call?.tool === 'string' ? call.tool : ''
            if (tool === '') {continue}
            const toolUseId = typeof call?.toolUseId === 'string' ? call.toolUseId : ''
            const written = await store.appendEvent(
              taskId,
              'tool_call',
              { tool, ...(toolUseId !== '' ? { toolUseId } : {}) },
              {
                runId: openRunId,
                source: 'agent',
                // 同一条 assistant 事件可以带多个 tool_use，内容键相同 → 用「序号 + 调用 id」区分，
                // 否则第二个真实调用会被第一个误判成重复而吞掉。
                dedupKey: headlessDedupKey(openRunId, event, `tc${i}:${toolUseId || tool}`)
              }
            )
            if (!written?.deduped) {summary.ingested += 1}
          }
        } else if (event?.kind === 'result') {
          const usageDelta = {}
          const headlessSessionId =
            typeof event.sessionId === 'string' && event.sessionId !== '' ? event.sessionId : null
          // D19：错误结束的判据原样落时间线（真机 T-65 只有这些字段可读）。
          // T-149：这一份同时是收口迁移的 detail——回合耗尽的判据只有挂在**这次迁移**上，
          // 才谈得上「这一轮是不是跑满了轮次」；挂在时间线上别的行都会把上一轮的形状漏给下一轮。
          const resultRow = {
            ...(event.isError !== undefined ? { isError: event.isError } : {}),
            ...(Number.isFinite(event.numTurns) ? { turns: event.numTurns } : {}),
            ...(Number.isFinite(event.tokens) ? { tokens: event.tokens } : {}),
            ...(headlessSessionId !== null ? { sessionId: headlessSessionId } : {}),
            ...(typeof event.subtype === 'string' && event.subtype !== ''
              ? { subtype: event.subtype }
              : {}),
            ...(typeof event.terminal_reason === 'string' && event.terminal_reason !== ''
              ? { terminal_reason: event.terminal_reason }
              : {}),
            ...(typeof event.error_code === 'string' && event.error_code !== ''
              ? { error_code: event.error_code }
              : {}),
            ...(Array.isArray(event.errors) && event.errors.length > 0
              ? { errors: event.errors }
              : {})
          }
          const written = await store.appendEvent(taskId, 'headless_result', resultRow, {
            runId: openRunId,
            source: 'agent',
            dedupKey: headlessDedupKey(openRunId, event, 'res')
          })
          if (!written?.deduped) {summary.ingested += 1}
          // D83 入账幂等：**先落事件、后记账**，撞键的重复行不再走一次用量。
          // creditRunUsage 还有一层「本轮高水位」：同一条 result 内容不同但同轮重复（真机 T-95
          // 的 13 + 5、T-103 的 67 + 15）也只记最大值一次，跨轮续跑各自从 0 起算照常累加（T-18 的
          // 2/2/3 = 7 逐字不变）。store 没实现 creditRunUsage 时退回 updateUsage 的增量语义。
          if (Number.isFinite(event.numTurns)) {usageDelta.turns = event.numTurns}
          if (Number.isFinite(event.tokens)) {usageDelta.tokens = event.tokens}
          if (Object.keys(usageDelta).length > 0) {
            if (typeof store.creditRunUsage === 'function') {
              await store.creditRunUsage(taskId, openRunId, usageDelta)
            } else {
              await store.updateUsage(taskId, usageDelta)
            }
          }
          // 收口前先补 sessionId，让下一轮续跑判据读得到（顺序也是时间线该有的：launched → transition）。
          // 重复行不补：首达那次已经补过。
          if (!written?.deduped && headlessSessionId !== null) {
            await captureHeadlessSessionId(taskId, headlessSessionId)
          }
          if (settle) {
            await handleAgentEvent({
              taskId,
              state: event.isError === true ? 'error' : 'done',
              payload: { source: 'headless_result' },
              // 只在错误结束时带判据：done 收口的 detail 里没有 subtype，塞一个空对象进去等于
              // 给「什么都没取证」造一个看起来像取证的形状。
              ...(event.isError === true ? { detail: { signal: 'result_line', ...resultRow } } : {})
            })
          }
        }
      } catch {
        // 单条事件失败不拖垮整批（事件流可能仍在增长）。
      }
    }
  }

  /**
   * 无头底座的 sessionId 并回时间线（F-206「sessionId 不变」的落地前提，真机 T-22/T-23 即栽在这里）：
   * 首轮 launch 时 runner 回不了会话 id（qodercli 的 session_id 只出现在 terminal JSONL 事件流里，
   * 见 orca-runner pollEvents 的 launch 注释「sessionId 恒 null」），真 id 随 headless_result 才回流；
   * 而 planResumeDispatch 的续跑判据读的是最后一条 'launched'.payload.sessionId —— 不补进去，
   * 无头任务的第二轮永远命中不了 resume（PRD 决议 27：只能重开一个 worktree/分支）。
   * D83 前这里是**追加**一条 launched（payload = 上一条展开 + sessionId）；现在 `null → 真 id`
   * 这一档改为**就地更新那一条**（setEventPayload，runId/paneKey/branch/worktree 元数据原样保留），
   * 于是一条运行只留一条 launched。锚点已有真 id 又观测到另一个真 id（lost / displaced）
   * 一律不动锚点（D84/D85 单向化，判据见 judgeObservedSession）。
   * 同一 sessionId 已在最后一条 launched 里则跳过
   * （pollEvents 每 tick 都会重读旧行，不跳过会刷屏）；时间线里没有 launched → 无处可挂，静默放弃。
   * 尽力而为：任何失败都不影响本轮收口。
   * @param {string} taskId
   * @param {string} sessionId
   */
  async function captureHeadlessSessionId(taskId, sessionId) {
    try {
      const events = await store.listEvents(taskId)
      const list = Array.isArray(events) ? events : []
      const lastLaunched = lastLaunchedEvent(list)
      if (!lastLaunched) {return}
      const prev =
        lastLaunched.payload && typeof lastLaunched.payload === 'object' ? lastLaunched.payload : {}
      if (prev.sessionId === sessionId) {return}
      // D84/D85 锚点单向化（判据单点 judgeObservedSession，runner/scheduler/main 三家共用）：
      // 只有「锚点还没有会话 id」= fill 才允许补记。lost（续跑轮没接上原会话）与 displaced
      // （首轮锚点被同一次运行的进程级 id 顶掉）都**不得动锚点**——补下去就等于把下一轮的
      // 续跑锚点换成尸体（真机 EV 8591 / T-135 的 9a697ada）。审计单点在 runner.pollEvents
      // （它先看到证据、摘除与记账同处一处），这里只守闸，绝不双发 session.displaced。
      const judge = judgeObservedSession(prev, sessionId)
      if (judge.action !== 'fill') {return}
      // D83：`sessionId: null → 真 id` 这一档**就地更新那一条 launched**，不再插第二条。
      // 无头首轮 launch 本来就带不回会话（terminal.create 时 sessionId 恒 null，见 orca-runner
      // 文件头），补记是它的第一次填充、不是新一轮运行——再插一条就让「一条一运行」变成
      // 「一条一运行 + 一条噪声」（真机 T-126 同 pane 两条 launched 的形状）。
      // store 没实现 setEventPayload（内存替身 / 老 store）时退回追加，行为与修复前逐字相同。
      if (
        typeof store.setEventPayload === 'function' &&
        Number.isInteger(lastLaunched.id) &&
        (await store.setEventPayload(taskId, lastLaunched.id, { ...prev, sessionId }))
      ) {
        return
      }

      await store.appendEvent(
        taskId,
        'launched',
        { ...prev, sessionId },
        { runId: lastLaunched.runId ?? null, source: 'scheduler' }
      )
    } catch {
      // 补录失败不阻断收口：下一次 result（或 TUI 路径的 agent.status.changed）还会再试。
    }
  }

  /**
   * B（D22）派发失败检测：派发后窗口内没有 agent 事件、终端尾部出现 CLI 立即失败特征 →
   * 收口 failed(dispatch_failed) + needs_you 干预 + 审计（含自动续跑抑制说明），并关掉本任务终端。
   * 在 ingestRunnerEvents 之后跑：本回合已回流 agent 事件的任务，探针侧无需再读终端（避免误判）。
   * 取证必须发生在状态迁移之前——runner.pollDispatchFailures 已把终端尾部摘录取完；D21 迁 failed
   * 会关终端，之后再读就晚了。
   * 自动续跑不重试同一派发失败：迁到终态 failed 后不再被认领，天然不会重新派发；审计里显式声明
   * autoResumeSuppressed 便于看板/事后解释。dispatch_failed 不在 CIRCUIT_FAILURE_REASONS 里，
   * 不参与熔断连败计数（它不是 agent 跑失败）。
   * 尽力而为：探针缺席/抛错直接跳过本轮，绝不影响派发与其余护栏。
   */
  async function detectDispatchFailures(summary) {
    // D29 运行期开关：窗口为 0 或负数时整条检测关闭（不调探针、不读终端）。默认 60000 不变。
    if (!(cfg.dispatchFailureWindowMs > 0)) {return}
    if (typeof runner.pollDispatchFailures !== 'function') {return}
    let failures
    try {
      failures = await runner.pollDispatchFailures({
        nowMs: now(),
        windowMs: cfg.dispatchFailureWindowMs
      })
    } catch {
      return
    }
    for (const failure of Array.isArray(failures) ? failures : []) {
      const taskId = failure?.taskId
      if (typeof taskId !== 'string') {continue}
      // 行快照可能过期，重读确认仍是 running 再动手（与 enforceTimeouts 同口径）。
      const fresh = await store.getTask(taskId)
      if (!fresh || fresh.status !== 'running') {continue}
      const paneKey = typeof failure.paneKey === 'string' ? failure.paneKey : null
      const excerpt = typeof failure.excerpt === 'string' ? failure.excerpt : ''
      const matched = failure.matched ?? null
      await store.transitionTask(taskId, 'failed', {
        reason: 'dispatch_failed',
        actor: 'scheduler',
        detail: { paneKey, reason: failure.reason, matched, excerpt }
      })
      await store.appendAudit(DISPATCH_FAILURE_AUDIT_KIND, {
        taskId,
        projectId: fresh.projectId ?? null,
        paneKey,
        reason: failure.reason,
        matched,
        excerpt,
        autoResumeSuppressed: true
      })
      if (typeof store.recordIntervention === 'function') {
        await store.recordIntervention(taskId, 'needs_you', {
          reason: 'dispatch_failed',
          paneKey,
          excerpt
        })
      }
      // D21：failed 是终态，关掉本任务全部已记录 fleet 终端（失败只记审计，不回滚 failed）。
      // D22c：终态同时尽力删除提示词文件。
      await closeRecordedTerminals(taskId, { context: 'dispatch_failed', cleanupPromptFile: true })
      summary.dispatchFailed++
    }
  }

  /**
   * D84：无头任务「终端读不到、事件也没有回来」的快速收口（真机 T-126 白占 running 40 分钟）。
   * 判据全部在 runner.pollGoneTerminals 里（连续 TERMINAL_GONE_TICK_THRESHOLD 个 tick 的
   * terminal.read 失败 + 最后一条 launched 之后零 agent 事件），本函数只做处置：
   * transition failed（reason 'terminal_gone'，detail 点名连续次数与阈值）+ audit + needs_you 干预
   * + 关终端/删提示词文件（D21/D22c 终态收口）。needs_you 是显式要求：看板除了 failed 还得有人
   * 看得见「这是基础设施死亡，不是 agent 跑砸」，人工可以直接走答复续跑通道重试。
   * 与 dispatch_failed 同口径：不进 CIRCUIT_FAILURE_REASONS（不计连败）。
   * 尽力而为：探针缺席/抛错直接跳过本轮；单条写失败不回滚已生效的迁移（对齐 dispatch_failed 的
   * try/catch 密度——记账通道挂了也不能让任务继续假 running）。
   */
  async function detectGoneTerminals(summary) {
    if (typeof runner.pollGoneTerminals !== 'function') {return}
    let candidates
    try {
      candidates = await runner.pollGoneTerminals()
    } catch {
      return
    }
    for (const item of Array.isArray(candidates) ? candidates : []) {
      const taskId = item?.taskId
      if (typeof taskId !== 'string' || taskId === '') {continue}
      // 行快照可能过期，重读确认仍是 running 再动手（与 detectDispatchFailures 同口径）。
      let fresh
      try {
        fresh = await store.getTask(taskId)
      } catch {
        continue
      }
      if (!fresh || fresh.status !== 'running') {continue}
      const paneKey = typeof item.paneKey === 'string' ? item.paneKey : null
      const consecutiveReadFailures = Number.isFinite(item.consecutiveReadFailures)
        ? item.consecutiveReadFailures
        : 0
      const tickThreshold = Number.isFinite(item.tickThreshold)
        ? item.tickThreshold
        : TERMINAL_GONE_TICK_THRESHOLD
      const basis = `terminal.read 连续 ${consecutiveReadFailures} 个 tick 失败（阈值 ${tickThreshold}），且最后一条 launched 之后零条 agent 事件`
      try {
        await store.transitionTask(taskId, 'failed', {
          reason: TERMINAL_GONE_REASON,
          actor: 'scheduler',
          detail: { paneKey, consecutiveReadFailures, tickThreshold, basis }
        })
      } catch {
        continue // 迁移没做成（状态已被别的路径改掉）：不记半套证据。
      }
      try {
        await store.appendAudit(TERMINAL_GONE_AUDIT_KIND, {
          taskId,
          projectId: fresh.projectId ?? null,
          paneKey,
          consecutiveReadFailures,
          tickThreshold,
          reason: basis
        })
      } catch {
        // 审计失败不回滚已生效的收口。
      }
      try {
        if (typeof store.recordIntervention === 'function') {
          await store.recordIntervention(taskId, 'needs_you', {
            reason: TERMINAL_GONE_REASON,
            paneKey,
            consecutiveReadFailures,
            tickThreshold
          })
        }
      } catch {
        // 干预记录失败同样不回滚收口。
      }
      await closeRecordedTerminals(taskId, {
        context: TERMINAL_GONE_REASON,
        cleanupPromptFile: true
      })
      summary.terminalGone++
    }
  }

  /**
   * D84 可见性：无头任务「终端活着、一轮下来零产出」的空转收口（真机 T-135 第二轮）。
   * 判据全部在 runner.pollEmptySpins 里（连续 EMPTY_SPIN_TICK_THRESHOLD 个 tick 读得通且
   * 尾部无任何 stream-json 事件行 + 最后一条 launched 之后零 agent 事件），本函数只做处置，
   * 形状与 detectGoneTerminals 逐字对齐（重读确认 running、迁移失败不记半套证据、
   * needs_you 让看板看得见、终态收口关终端删提示词文件）。
   * 尽力而为：探针缺席/抛错直接跳过本轮。
   */
  async function detectEmptySpins(summary) {
    if (typeof runner.pollEmptySpins !== 'function') {return}
    let candidates
    try {
      candidates = await runner.pollEmptySpins()
    } catch {
      return
    }
    for (const item of Array.isArray(candidates) ? candidates : []) {
      const taskId = item?.taskId
      if (typeof taskId !== 'string' || taskId === '') {continue}
      // 行快照可能过期，重读确认仍是 running 再动手（与 detectGoneTerminals 同口径）。
      let fresh
      try {
        fresh = await store.getTask(taskId)
      } catch {
        continue
      }
      if (!fresh || fresh.status !== 'running') {continue}
      const paneKey = typeof item.paneKey === 'string' ? item.paneKey : null
      const quietTicks = Number.isFinite(item.quietTicks) ? item.quietTicks : 0
      const tickThreshold = Number.isFinite(item.tickThreshold)
        ? item.tickThreshold
        : EMPTY_SPIN_TICK_THRESHOLD
      const basis = `terminal.read 连续 ${quietTicks} 个 tick 可读且零产出（阈值 ${tickThreshold}），最后一条 launched 之后零条 agent 事件、无 result 行`
      // F-735：判死时刻的归因证据。探针四格 + 此前被否决的次数一律由 runner 随候选带回来，
      // 这里只做**形状收口**（脏值/缺值 → null），迁移 detail 与审计共用这同一组值——
      // 写两套口径迟早会让看板上那条和审计里那条对不上号。
      // 取不到必须是 null，不许用 0 冒充「没有转录」：0 字节的转录和「压根没采到样」是两件事，
      // 事后复盘 T-180 那类误杀要分辨的正是这两件事。
      const textOrNull = (v) => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null)
      const transcriptEvidence = {
        transcriptStatus: textOrNull(item.transcriptStatus),
        transcriptBytes: Number.isFinite(item.transcriptBytes) ? item.transcriptBytes : null,
        transcriptMtimeMs: Number.isFinite(item.transcriptMtimeMs) ? item.transcriptMtimeMs : null,
        transcriptPath: textOrNull(item.transcriptPath),
        transcriptReason: textOrNull(item.transcriptReason),
        vetoedCount: Number.isFinite(item.vetoedCount) ? item.vetoedCount : null
      }
      try {
        await store.transitionTask(taskId, 'failed', {
          reason: EMPTY_SPIN_REASON,
          actor: 'scheduler',
          detail: { paneKey, quietTicks, tickThreshold, basis, ...transcriptEvidence }
        })
      } catch {
        continue // 迁移没做成（状态已被别的路径改掉）：不记半套证据。
      }
      try {
        await store.appendAudit(EMPTY_SPIN_AUDIT_KIND, {
          taskId,
          projectId: fresh.projectId ?? null,
          paneKey,
          quietTicks,
          tickThreshold,
          launchedAt: item.launchedAt ?? null,
          reason: basis,
          ...transcriptEvidence
        })
      } catch {
        // 审计失败不回滚已生效的收口。
      }
      try {
        if (typeof store.recordIntervention === 'function') {
          await store.recordIntervention(taskId, 'needs_you', {
            reason: EMPTY_SPIN_REASON,
            paneKey,
            quietTicks,
            tickThreshold
          })
        }
      } catch {
        // 干预记录失败同样不回滚收口。
      }
      await closeRecordedTerminals(taskId, { context: EMPTY_SPIN_REASON, cleanupPromptFile: true })
      summary.emptySpin++
    }
  }

  /**
   * TUI 底座的 token 入账（F-303）：runner 可选实现 pollUsage()（orca-runner 的
   * agent.listSessions 反查 workspace 会话累计 tokens），本函数负责**差分**入账：
   * delta = 观测累计 − store.getUsage().tokens（已入账水位线），delta>0 才 updateUsage。
   * updateUsage 是增量语义（tokens_total = COALESCE(tokens_total,0)+?），直接塞累计值会每轮翻倍。
   * 差分基线取 store 而非内存/kv：TUI 任务的 tokens 通道只有本函数一个写者（hooks 只写 turns，
   * headless 分支只碰无头 agentKind），所以 tokens_total 等价于「已入账值」，且天然重启安全。
   * 不入时间线（每 tick 都可能增长，写事件会淹掉看板），数值经 observer 的 usage 投影可见。
   * 尽力而为：pollUsage 缺席/瞬态抛错直接跳过；宿主压根不支持会话历史（code
   * RUNNER_USAGE_UNSUPPORTED）时只记一次 audit('usage.tui_unavailable') 说明原因，之后不再刷。
   */
  async function ingestTuiUsage(summary) {
    // getUsage 是差分的水位线来源：缺它就无法知道「已入账多少」，照观测值全额累加会每轮翻倍，
    // 所以宁可整条通道跳过（本通道的已知偏差是漏记、不是虚高）。
    if (typeof runner.pollUsage !== 'function' || typeof store.getUsage !== 'function') {return}
    let batches
    try {
      batches = await runner.pollUsage()
    } catch (err) {
      if (err?.code !== RUNNER_USAGE_UNSUPPORTED || usageChannelNoted) {return}
      usageChannelNoted = true
      try {
        await store.appendAudit('usage.tui_unavailable', { reason: err?.message ?? String(err) })
      } catch {
        // 审计失败也无妨：这条通道本就静默跳过。
      }
      return
    }
    for (const batch of Array.isArray(batches) ? batches : []) {
      const taskId = batch?.taskId
      if (typeof taskId !== 'string' || taskId === '') {continue}
      try {
        const credited = (await store.getUsage(taskId))?.tokens ?? null
        const delta = computeUsageCredit(batch?.tokens, credited)
        if (delta <= 0) {continue}
        await store.updateUsage(taskId, { tokens: delta })
        summary.usageIngested += 1
      } catch {
        // 单任务入账失败不拖垮整批（下轮水位线还在，会补上）。
      }
    }
  }

  /**
   * 熔断记账（F-306）：失败迁移后调用。从时间线重推连败数，达到 circuitFailureLimit 且当前
   * 窗口未通知过时：appendEvent('circuit_open') + recordIntervention('needs_you') + appendAudit。
   * 尽力而为：失败迁移已生效，记账通道挂了不回滚（对齐 task-actions recordSideEffects 口径）。
   * @param {string} taskId
   * @param {string} reason 触发本轮记账的失败 reason（timeout_final / agent_error / launch_failed）
   */
  async function noteFailureSafe(taskId, reason) {
    try {
      const events = await store.listEvents(taskId)
      const streak = countConsecutiveFailures(events)
      if (streak < cfg.circuitFailureLimit || circuitNotified(events)) {return}
      const humanReason = `连续失败 ${streak} 次，熔断转人工（最后一次: ${reason}）`
      await store.appendEvent(
        taskId,
        CIRCUIT_EVENT_KIND,
        {
          streak,
          limit: cfg.circuitFailureLimit,
          lastReason: reason,
          reason: humanReason
        },
        { source: 'scheduler' }
      )
      if (typeof store.recordIntervention === 'function') {
        await store.recordIntervention(taskId, 'needs_you', {
          reason: 'circuit_open',
          streak,
          limit: cfg.circuitFailureLimit,
          lastReason: reason
        })
      }
      await store.appendAudit('circuit_open', {
        taskId,
        streak,
        limit: cfg.circuitFailureLimit,
        lastReason: reason
      })
    } catch {
      // 记账失败不影响已生效的状态迁移。
    }
  }

  /**
   * D69：解析出的主线与宿主实际 fork 到的 commit 对不上——基线可疑。审计 + 时间线各一条，
   * 后者是为了让「变更概要那串数字按坏基线算」这件事在看板上看得见，而不是事后靠人肉比 git。
   * 尽力而为：记账失败不回滚派发（agent 已经起来了）。
   */
  async function noteBaseSuspect(claimed, { resolvedBase, observedHead, resolvedRef }) {
    const conclusion = `基线可疑：解析到的主线 ${resolvedRef ? `${resolvedRef} ` : ''}@${resolvedBase.slice(
      0,
      8
    )} 与 fork 点 ${observedHead.slice(0, 8)} 不一致，diff 与变更概要的量级仅供参考`
    try {
      await store.appendAudit(BASE_SUSPECT_AUDIT_KIND, {
        taskId: claimed.id,
        projectId: claimed.projectId,
        baseRef: resolvedRef ?? null,
        baseResolved: resolvedBase,
        baseObservedHead: observedHead,
        conclusion
      })
    } catch {
      // 审计通道挂了不影响时间线那条。
    }
    try {
      await store.appendEvent(
        claimed.id,
        BASE_SUSPECT_EVENT_KIND,
        { reason: conclusion, baseResolved: resolvedBase, baseObservedHead: observedHead },
        { source: 'scheduler' }
      )
    } catch {
      // 同上。
    }
  }

  /**
   * D69：缺省 base 且 runner 没解析出主线 tip —— 明确降级（tasks.base 留空，payload 记
   * baseSource: null），绝不沿用宿主观测到的 head。不拒派：拒派会把一次记账缺陷升级成可用性事故，
   * 而 base 为空时 fleet.diff / change_summary 按设计跳过，宁可没有数字也不要失真 100 倍的数字。
   */
  async function noteBaseUnresolved(claimed, resolution, observedHead) {
    if (typeof store.appendAudit !== 'function') {return}
    try {
      await store.appendAudit(BASE_UNRESOLVED_AUDIT_KIND, {
        taskId: claimed.id,
        projectId: claimed.projectId,
        reason: baseResolveReason(resolution),
        baseObservedHead: observedHead,
        conclusion: '未解析到本项目主线基线，本次派发不写 tasks.base（不用宿主默认基线）'
      })
    } catch {
      // 记账失败不影响派发。
    }
  }

  async function enforceTimeouts(summary) {
    const running = await store.listTasks({ status: 'running' })
    const at = now()
    for (const row of running) {
      if (!row.startedAt) {continue}
      const startedMs = Date.parse(row.startedAt)
      if (!Number.isFinite(startedMs)) {continue}
      const timeoutSec = row.timeoutSec ?? cfg.timeoutSec
      const elapsedMs = at - startedMs
      if (elapsedMs <= timeoutSec * 1000) {continue}
      // 行快照可能过期，重读确认仍是 running 再动手
      const fresh = await store.getTask(row.id)
      if (!fresh || fresh.status !== 'running') {continue}
      // 熔断（F-306）：连败达到阈值的任务不再自动续跑（连败窗口内无成功/人工决策才会保持阈值，
      // 人工重派一轮成功即清零），直接走 timeout_final 收口。
      let streak = 0
      try {
        streak = countConsecutiveFailures(await store.listEvents(fresh.id))
      } catch {
        streak = 0 // 时间线读不到时按无连败处理：护栏主流程（F-301）不被熔断读数拖垮。
      }
      const circuitOpen = streak >= cfg.circuitFailureLimit
      // E6：这里只做「墙钟重新起算」那一半——新一轮 claim 会重写 startedAt、开新 run 行，
      // 回合预算由新一轮 CLI 进程自己数；工作树那一半在 launchClaimed 的复用分岔里（不建新树）。
      if (!circuitOpen && fresh.resumedCount < cfg.autoResumeMax) {
        const resumedCount = await store.bumpResumedCount(fresh.id)
        await store.appendEvent(
          fresh.id,
          'timeout',
          { timeoutSec, elapsedMs, resumedCount },
          { source: 'scheduler' }
        )
        await store.transitionTask(fresh.id, 'paused', {
          reason: 'timeout',
          actor: 'scheduler',
          detail: { timeoutSec, elapsedMs }
        })
        await store.transitionTask(fresh.id, 'queued', {
          reason: AUTO_RESUME_QUEUE_REASON,
          actor: 'scheduler',
          detail: { resumedCount }
        })
        // 自动续跑要有自己的时间线行：transition 只说「进了 queued」，看板已有的「自动续跑」文案
        // 一直等不到事件 kind，事后只能靠 launched 条数反推这是第几轮（决议 28）。
        await store.appendEvent(
          fresh.id,
          'auto_resumed',
          { timeoutSec, elapsedMs, resumedCount },
          { source: 'scheduler' }
        )
        await store.appendAudit('timeout_resume', {
          taskId: fresh.id,
          resumedCount,
          timeoutSec,
          elapsedMs
        })
        summary.timeoutResumed++
      } else {
        await store.transitionTask(fresh.id, 'failed', {
          reason: 'timeout_final',
          actor: 'scheduler',
          detail: { timeoutSec, elapsedMs }
        })
        await store.appendEvent(
          fresh.id,
          'timeout_final',
          { timeoutSec, elapsedMs },
          { source: 'scheduler' }
        )
        await store.appendAudit('timeout_final', { taskId: fresh.id, timeoutSec, elapsedMs })
        await noteFailureSafe(fresh.id, 'timeout_final')
        // D21：超时收口=终态，关掉本任务全部已记录 fleet 终端（失败只记审计，不回滚 failed）。
        // D22c：终态同时尽力删除提示词文件。
        await closeRecordedTerminals(fresh.id, {
          context: 'timeout_final',
          cleanupPromptFile: true
        })
        summary.timeoutFailed++
      }
    }
  }

  /**
   * 收口「派发丢失」的孤儿 running 行（F-603 回收 × F-304 护栏之间的缝，真机见 archive §2.12）：
   * worker 若在 `runner.launch` 的 await 期间被回收，任务已经是 running、runs 行开着，但 launched
   * 事件与 launch audit 永远补不上；重启后没有任何逻辑认领它，看板会显示一个假的「运行中」直到
   * timeoutSec（默认 1800s = 半小时）才被护栏收口。这里在宽限期后直接判 failed（reason 'launch_lost'），
   * 让名额与看板状态在半分钟内回到可信。
   * 判据只用时间线、不依赖 run 盖章：本 run 的 startedAt 之后没有任何 launched 事件即视为派发没落库
   * （历史 launched 的 run_id 可能是 NULL，按 run 过滤会误杀真在跑的任务）。
   * 读不到时间线就不动手：误杀一次真在跑的派发，比晚半小时收口一个孤儿更糟。
   */
  async function reapLaunchOrphans() {
    let running
    try {
      running = await store.listTasks({ status: 'running' })
    } catch {
      return
    }
    const at = now()
    for (const row of Array.isArray(running) ? running : []) {
      if (!row?.startedAt) {continue}
      const startedMs = Date.parse(row.startedAt)
      if (!Number.isFinite(startedMs)) {continue}
      if (at - startedMs <= LAUNCH_ORPHAN_GRACE_MS) {continue}
      let events
      try {
        events = await store.listEvents(row.id)
      } catch {
        continue
      }
      const launchedAfterStart = (Array.isArray(events) ? events : []).some((event) => {
        const atMs = Date.parse(event?.at ?? '')
        return event?.kind === 'launched' && Number.isFinite(atMs) && atMs >= startedMs
      })
      if (launchedAfterStart) {continue}
      // 行快照可能过期，重读确认仍是 running 再动手（与 enforceTimeouts 同口径）。
      const fresh = await store.getTask(row.id)
      if (!fresh || fresh.status !== 'running') {continue}
      const elapsedMs = at - startedMs
      await store.transitionTask(fresh.id, 'failed', {
        reason: 'launch_lost',
        actor: 'scheduler',
        detail: { elapsedMs, graceMs: LAUNCH_ORPHAN_GRACE_MS }
      })
      await store.appendAudit('launch_lost', { taskId: fresh.id, elapsedMs })
      await noteFailureSafe(fresh.id, 'launch_lost')
      // D21：派发丢失收口成 failed，历史轮次若还挂着 fleet 终端一并关掉（本轮没有新终端）。
      // D22c：终态同时尽力删除提示词文件。
      await closeRecordedTerminals(fresh.id, { context: 'launch_lost', cleanupPromptFile: true })
    }
  }

  async function dispatch(summary) {
    const limits = { projectLimit: cfg.projectLimit, globalLimit: cfg.globalLimit }
    for (let i = 0; i < MAX_DISPATCH_PER_TICK; i++) {
      const atCap = (await store.countActive()).active >= cfg.globalLimit
      if (!atCap) {
        const claimed = await store.claimNextQueued(limits)
        if (!claimed) {break}
        await launchClaimed(claimed, summary)
        continue
      }
      // 到顶仍试领一次兜底：契约字面 ACTIVE_STATUSES 含 queued，若 countActive 把排队任务计入
      // （sqlite 版即如此），纯预检断流会让等待派发的长队列永久饿死。名额的最终裁决是
      // claimNextQueued 的事务性在跑数检查（F-105）；它放行说明确认有余量，领不到才真正收手。
      const claimed = await store.claimNextQueued(limits)
      if (!claimed) {break}
      await launchClaimed(claimed, summary)
    }
    // D8：本轮领不到货的原因可能在项目级（名额被 running + wait_review 占满），而这在派发结果里
    // 完全看不出来。补一条可见性审计（一段饥饿一条，释放记 cleared），不改任何派发判定。
    try {
      await noteQueueStarvation()
    } catch {
      // 可见性记账失败不影响派发本身。
    }
  }

  /**
   * WP3.2：派发时刻给任务提示词拼「收尾指令」，返回**新的任务行浅拷贝**，绝不回写 claimed。
   *
   * 为什么放在调度器这一层（而不是只靠 agent.prompt.before 钩子）：真机 T-37 证明插件的派发路径
   * 是 host 的 workspace.create / terminal.create，宿主按「插件代人工送字」记账，**不送**
   * agent.prompt.before 钩子——钩子那条注入通道对 fleet 自己的派发是空转的，结果 agent 干完活
   * 不提交，F-401 的 change_summary 与 F-402 的 diff（都以分支上有提交为前提）断在第一步。
   * 钩子保留为兜底（宿主自发的 launch / orchestration 提示词），并且幂等：文本里已有
   * FLEET_WRAP_UP_MARKER 就不再拼第二份。
   *
   * 硬约束：**库里 tasks.prompt 必须是用户原文**。看板卡片、fleet.why、审计读的都是任务行，
   * 拼出来的收尾指令只活在交给 runner/host 的那份拷贝里。claimed 有可能是 store 的活引用
   * （内存 fake 版就是），所以这里只用 {...claimed, prompt}，绝不 claimed.prompt = ...。
   *
   * 审计（记账失败不拖垮派发，与 launch 分支同口径）：
   * - 拼成功 → prompt.wrap_up {taskId, promptLength, rawLength, sentLength, via:'dispatch'}（不落原文，
   *   避免审计里出现长文本）
   * - 超过 32KB 护栏 → prompt.wrap_up_skipped {taskId, promptLength, rawLength, sentLength,
   *   reason:'size'}，**原样发送**，不静默截断（截断会把用户的要求切掉，比不追加更坏）。
   *   D31：这条只在「正文真的会进命令行」时成立——TUI 底座的 workspace.create prompt 与无头的
   *   内联兜底路径受它约束；无头的文件通道正常路径由 withHeadlessDispatchWrapUp 关掉护栏，
   *   长简报照样拼收尾指令，不产生 skipped。
   * - promptLength 是历史字段，一直是原文长度；rawLength/sentLength 才是「原文多长 / 实际发出去多长」。
   *   两个数都记是因为 kind 已经声称注入了，只看 promptLength 的人无法回推收尾指令是否真的拼上（D9）。
   * - reason 'empty' / 'already' 不记审计：前者本来就不会成功派发（无头路径要抛错），后者是
   *   runner/钩子已拼过，重记一条只会让审计看着像注入了两次。
   *
   * D15（宿主 terminal.create 的 command ≤4096 字符）：无头底座最终发的是 buildHeadlessCommand
   * 拼出的整行命令，收尾指令会让它越界（T-54：3936 原文 +161 = 4097，再叠命令前缀即被宿主拒绝）。
   * 无头任务改走 planHeadlessDispatchPrompt 的统一规划：原样 → 去掉收尾指令（reason
   * 'command_limit'）→ 截断（reason 'command_truncated' + truncatedChars），并带上 commandLength；
   * 交给 runner 的浅拷贝盖 wrapUpPrepared，runner 不再二次注入。TUI 底座走 workspace.create 的
   * prompt 通道，不受 command 上限约束，维持原有 32KB 逻辑。
   * @param {TaskRow} claimed
   * @returns {Promise<TaskRow>}
   */
  async function withDispatchWrapUp(claimed) {
    const raw = typeof claimed.prompt === 'string' ? claimed.prompt : ''
    if (isHeadlessAgentKind(claimed.agentKind)) {return withHeadlessDispatchWrapUp(claimed, raw)}
    const wrapped = applyFleetWrapUp(raw)
    if (wrapped.action === 'inject' || wrapped.reason === 'size') {
      const kind = wrapped.action === 'inject' ? 'prompt.wrap_up' : 'prompt.wrap_up_skipped'
      try {
        await store.appendAudit(kind, {
          taskId: claimed.id,
          // promptLength 保留原文长度（历史字段，既有读取方还在用）；rawLength/sentLength 才是
          // 「原文多长 / 实际发出去多长」，只记前者会让「已注入」在审计里看着像没注入（D9）。
          promptLength: raw.length,
          rawLength: raw.length,
          sentLength: wrapped.text.length,
          ...(kind === 'prompt.wrap_up' ? { via: 'dispatch' } : { reason: 'size' })
        })
      } catch {
        // 审计挂了不影响「文本已按护栏口径组装好」这个事实。
      }
    }
    // 未注入（empty/already/size）时 text 与 raw 全等 → 原样把 claimed 交下去，连拷贝都省了。
    return wrapped.text === raw ? claimed : { ...claimed, prompt: wrapped.text }
  }

  /**
   * 无头底座的收尾指令注入 + D22c 文件通道。
   *
   * 正常路径：把最终提示词（原文 + 收尾指令，一字不截）UTF-8 写入任务专属文件，交给 runner
   * 的浅拷贝盖 `promptFile`；runner 只把指针 + `--attachment` 拼进命令行，正文永不进 argv
   * （PowerShell 5.1 重拼 Win32 命令行时会吃掉内嵌双引号，引用不是无损载体）。提示词长度与
   * 命令行长度因此解耦，D23 的尾部截断在正常路径不再触发。
   * **D31**：正文既不进 argv，`applyFleetWrapUp` 的 32KiB 尺寸护栏在这条路上前提就不成立（它的
   * 存在理由是「逼近宿主提示词上限会让整次启动被拒」，文件通道碰不到那个上限）。正常路径因此
   * 按 `sizeGuard:false` 组装——再长的简报也带收尾指令，F-401/F-402 的交付链不断。
   * 审计口径随之分开：正常路径**不可能**再产生 `prompt.wrap_up_skipped`；只有兜底路径（内联
   * 引用，正文真的进命令行）才继续受 32KiB 与 4096 约束并记 `reason:'size'`。
   *
   * 兜底路径：仅当文件写入抛错（目录不可写/磁盘故障这类真实边界）时退回既有内联引用 +
   * D15 阶梯（planHeadlessDispatchPrompt，原样 → 去收尾指令 → 截断），并记一条
   * `prompt.file_fallback` 说明走了兜底；正常路径不产生该审计。兜底路径的收尾指令判据用
   * 带护栏的 `applyFleetWrapUp(raw)`，与改动前逐字相同。
   *
   * 审计只记路径与字符数，绝不落提示词正文。`model`（D33）取真正拼进命令行的那个值
   * （headlessModelArg 与 buildHeadlessCommand 共用同一判据，两侧不会分叉）。
   * @param {TaskRow} claimed
   * @param {string} raw 库里原文
   * @returns {Promise<TaskRow>}
   */
  async function withHeadlessDispatchWrapUp(claimed, raw) {
    // 空提示词维持旧行为：不写文件，交给 runner 的内联路径抛「无 prompt」。
    if (raw === '') {return { ...claimed, prompt: raw, wrapUpPrepared: true }}
    const model = headlessModelArg(cfg.headlessModel)
    // D31：文件通道下正文不进命令行，尺寸护栏（它的理由是宿主提示词长度上限）在这里不成立。
    const wrapped = applyFleetWrapUp(raw, { sizeGuard: false })
    const promptFile = fleetDispatchPromptPath(claimed.id)
    let delivered = false
    try {
      await writeDispatchPromptFile(promptFile, wrapped.text, { fs: fsDeps })
      delivered = true
    } catch {
      delivered = false
    }
    if (delivered) {
      let commandLength = 0
      try {
        // 与 runner 同一组装函数：命令长度审计仍是看板观察派发规模的来源。
        commandLength = buildHeadlessCommand({
          ...claimed,
          prompt: wrapped.text,
          promptFile,
          model
        }).length
      } catch {
        commandLength = 0
      }
      const detail = {
        taskId: claimed.id,
        promptLength: raw.length,
        rawLength: raw.length,
        sentLength: wrapped.text.length,
        commandLength
      }
      try {
        if (wrapped.action === 'inject') {
          // D31：护栏在这里不成立 → 这条路只可能「注入」或「上游已拼过（already，不记）」，
          // 绝不产生 prompt.wrap_up_skipped（长简报被静默摘掉收尾指令曾是 D31 的病灶）。
          await store.appendAudit('prompt.wrap_up', { ...detail, via: 'dispatch' })
        }
        await store.appendAudit(PROMPT_FILE_AUDIT_KIND, {
          taskId: claimed.id,
          promptFile,
          promptLength: wrapped.text.length,
          commandLength,
          model
        })
      } catch {
        // 记账失败不影响已写好的文件与发送。
      }
      return {
        ...claimed,
        prompt: wrapped.text,
        promptFile,
        wrapUpPrepared: true,
        model
      }
    }
    // —— 兜底：文件写入失败，退回内联引用（32KiB 护栏与 D15 阶梯仅在此路径生效）。 ——
    const guarded = applyFleetWrapUp(raw)
    const plan = planHeadlessDispatchPrompt({ ...claimed, prompt: raw, model })
    try {
      const detail = {
        taskId: claimed.id,
        promptLength: raw.length,
        rawLength: raw.length,
        sentLength: plan.prompt.length,
        commandLength: plan.commandLength
      }
      if (guarded.reason === 'size' || plan.reason === 'size') {
        // 兜底路径的超限跳过：reason 保持 size（老行为），D15 阶梯若还裁了正文另记 truncatedChars，
        // 免得「没拼收尾指令是因为超 32KiB」这条信息被 command_truncated 盖掉。
        await store.appendAudit('prompt.wrap_up_skipped', {
          ...detail,
          reason: 'size',
          truncatedChars: plan.truncatedChars
        })
      } else if (plan.reason === 'ok') {
        await store.appendAudit('prompt.wrap_up', { ...detail, via: 'dispatch' })
      } else if (plan.reason === 'command_limit') {
        await store.appendAudit('prompt.wrap_up_skipped', { ...detail, reason: 'command_limit' })
      } else if (plan.reason === 'command_truncated') {
        await store.appendAudit('prompt.wrap_up_skipped', {
          ...detail,
          reason: 'command_truncated',
          truncatedChars: plan.truncatedChars
        })
      }
      await store.appendAudit(PROMPT_FILE_FALLBACK_AUDIT_KIND, {
        taskId: claimed.id,
        promptFile,
        promptLength: raw.length,
        reason: 'write_failed'
      })
    } catch {
      // 记账失败不影响兜底发送。
    }
    return { ...claimed, prompt: plan.prompt, wrapUpPrepared: true, model }
  }

  async function launchClaimed(claimed, summary) {
    // F-206 续跑分岔 + E6 超时轮复用：命中 planResumeDispatch 的任务一律**不再建工作树**。
    // - 人工 answered / resumed_by_user（有会话锚点）→ runner.resume（同树同会话），抛错回退 launch
    //   （人工路的回退仍会拿到一棵新树——这是既有口径，E6 只改超时自动续跑，见 resumeClaimed）。
    // - 超时 timeout_auto_resume：有锚点先试 resume（同树同会话）；没锚点或 resume 抛错就退化成
    //   「同树重开一轮」——runner.launch 带 reuseWorkspaceId，runner 在该 workspace 里直接
    //   terminal.create，绝不 workspace.create。
    //   为什么超时轮优先重开而不是 --resume：会撞到墙钟的轮次往往根本没跑出 headless_result，
    //   锚点压根不存在（无头首轮 launch 的 sessionId 恒 null）。
    // 关键纪律：超时轮**不许**落回不带 reuseWorkspaceId 的全量 launch——那正是宿主加 `-2`/`-3`
    // 后缀、原树失去指针的成因。底座 A（TUI）没有「既有 workspace 里重开 agent」的宿主面，
    // runner 会如实抛错 → 走下面的 launch_failed 显式收口（failClass=dispatch_failure 看得见）。
    let reuseWorkspaceId = null
    if (typeof runner.resume === 'function') {
      const plan = await planResume(claimed)
      if (plan?.auto) {
        if (plan.sessionId !== null && (await resumeClaimed(claimed, plan, summary))) {return}
        reuseWorkspaceId = plan.workspaceId
      } else if (plan && (await resumeClaimed(claimed, plan, summary))) {
        return
      }
    }
    try {
      // 与接线前同一口径：拼提示词/写文件通道的抛错也走下面的 launch_failed 显式收口，
      // 不能让它裸奔出 tick（那样任务会卡在 running）。
      const dispatchTask = await withDispatchWrapUp(claimed)
      const result =
        (await runner.launch(
          reuseWorkspaceId === null ? dispatchTask : { ...dispatchTask, reuseWorkspaceId }
        )) ?? {}
      // worktree 元数据（真实 branch / worktree 名 / 绝对路径 / head）：runner 从 workspace.list 回查
      // （见 orca-runner.mjs launch）。只收 runner 显式返回的字段（undefined 不动库），落库到
      // TaskRow.branch/worktreeName/worktreePath（TaskView 与 PR 通道 task-actions 按
      // TaskRow.worktreePath 读取）；store 缺 setTaskWorktree（内存桩/旧 fake）时跳过。
      // 落库失败不回滚派发：agent 已经起来了，元数据缺失只损失观测/PR 信息。
      const meta = {}
      if (result.branch !== undefined) {meta.branch = result.branch}
      if (result.worktreeName !== undefined) {meta.worktreeName = result.worktreeName}
      if (result.worktreePath !== undefined) {meta.worktreePath = result.worktreePath}
      // base 的三个来源（D69 重排；PRD 决议 22b 的「拿观测 head 当基线」已废）：
      // 1) 调用方显式给的 base：createTask 落库即权威，launch 时已作为 baseBranch 传给宿主，绝不覆盖；
      // 2) 缺省 base：runner 在 workspace.create **之前**解析出的本项目主线 tip
      //    （result.baseResolution.sha，见 orca-runner.mjs 的 resolveProjectMainline）；
      // 3) 两者都没有：base 留空（不猜、不考古），并显式记 baseSource: null + 一条降级审计。
      //    观测到的 head 从此只作对照——宿主走它自己的默认基线时，那个读数就是坏基线本身
      //    （真机 T-114…T-117 的 661efe8b：上游快照、比主线落后 261 个提交、连 plugins/ 都没有），
      //    所以它绝不再回写 tasks.base。**观测值只作 diff 起点，绝不当作派单基线回写。**
      const explicitBase = typeof claimed.base === 'string' && claimed.base.trim() !== ''
      const observedHead =
        typeof result.head === 'string' && result.head.trim() !== '' ? result.head.trim() : null
      const resolvedRef = cleanRef(result.baseResolution?.ref)
      const resolvedSha = cleanRef(result.baseResolution?.sha)
      const resolvedBase = explicitBase ? null : (resolvedSha ?? resolvedRef)
      let baseSource = null
      if (explicitBase) {baseSource = 'explicit'}
      else if (resolvedBase) {baseSource = 'repo-mainline'}
      if (resolvedBase) {meta.base = resolvedBase}
      // 只在「两边都是干净 rev 且对不上」时判可疑：显式 base 是分支名、head 是 sha，
      // 形状不同不构成证据，不能拿它刷审计。
      const baseMismatch =
        !explicitBase &&
        !!resolvedBase &&
        !!observedHead &&
        isRevLike(resolvedBase) &&
        isRevLike(observedHead) &&
        resolvedBase !== observedHead
      // E6 指针守卫：复用轮**绝不回写** worktreeName/worktreePath/branch。
      // 这一轮的 runner 从 workspace.list 读到的本该还是同一棵树，写回去只是把「runner 到底
      // 有没有偷偷换树」这件事掩盖掉；而一旦它真换了（宿主撞名加后缀），这次覆盖就是原树
      // 失去库里唯一指针、变成孤儿的那一刻。宁可让指针停在首轮那棵树上。
      if (
        reuseWorkspaceId === null &&
        Object.keys(meta).length > 0 &&
        typeof store.setTaskWorktree === 'function'
      ) {
        try {
          await store.setTaskWorktree(claimed.id, meta)
        } catch {
          // 元数据落库失败不拖垮派发；'launched' 事件仍会记录一份（时间线兜底）。
        }
      }
      // 复用轮不重新 fork，基线结论沿用首轮（tasks.base 已在库），不再刷 base 审计。
      if (reuseWorkspaceId === null) {
        if (baseMismatch) {
          await noteBaseSuspect(claimed, { resolvedBase, observedHead, resolvedRef })
        } else if (!explicitBase && !resolvedBase) {
          await noteBaseUnresolved(claimed, result.baseResolution, observedHead)
        }
      }
      // 'launched' payload 形状是契约（{ runId, paneKey, sessionId? }）：无头底座（F-203）的
      // runner 返回 sessionId: null，照实带上；TUI 底座不返回（main.mjs 的 sessionId 捕获负责补）。
      await store.appendEvent(
        claimed.id,
        'launched',
        {
          runId: result.runId ?? null,
          paneKey: result.paneKey ?? null,
          // E6 证据位：这一轮没建工作树，是在首轮那棵树里重开的（run 是新的，树不是）。
          // 没有这个键 = 首轮/新建树；老库里读不到该键的按新建处理，不影响续跑判据。
          ...(reuseWorkspaceId === null ? {} : { worktreeReused: true }),
          ...(result.sessionId !== undefined ? { sessionId: result.sessionId } : {}),
          ...(Object.keys(meta).length > 0 ? meta : {}),
          // baseSource 恒有值可辨：'explicit' / 'repo-mainline' / null（降级）。老库里
          // 'head-at-create' 是 D69 之前的坏来源，不再产出，但查询侧要认得它。
          baseSource,
          ...(baseMismatch ? { baseMismatch: true, baseObservedHead: observedHead } : {})
        },
        { runId: await currentRunId(claimed.id), source: 'scheduler' }
      )
      // D17：无头派发的实际回合上限与来源（explicit / default）写进派发审计，事后能判断任务
      // 是不是被回合上限掐死。TUI 底座没有 --max-turns 旗标（回合计数归 hooks），不记这两个字段。
      // D33：model 同样只属于无头底座——记的是真正拼进命令行的 `-m` 值（headlessModelArg 口径），
      // 环境覆盖被拒时这里落的也是回落值，真机能一眼对账。
      const headlessMaxTurns = isHeadlessAgentKind(claimed.agentKind)
        ? resolveHeadlessMaxTurns(claimed.maxTurns)
        : null
      await store.appendAudit('launch', {
        taskId: claimed.id,
        projectId: claimed.projectId,
        runId: result.runId ?? null,
        ...(headlessMaxTurns
          ? {
              maxTurns: headlessMaxTurns.maxTurns,
              maxTurnsSource: headlessMaxTurns.source,
              model: headlessModelArg(cfg.headlessModel)
            }
          : {})
      })
      summary.launched++
      // D21：新轮次拿到新 paneKey 且 launched 已落库，best-effort 关掉历史轮次的终端
      // （严格排除本次新终端，止住「每轮多一个」）。失败只记审计，不影响已起来的本轮 agent。
      await closeRecordedTerminals(claimed.id, {
        exclude:
          typeof result.paneKey === 'string' && result.paneKey !== '' ? [result.paneKey] : [],
        context: 'new_round'
      })
    } catch (err) {
      const message = err?.message ?? String(err)
      await store.transitionTask(claimed.id, 'failed', {
        reason: 'launch_failed',
        actor: 'scheduler',
        detail: { message }
      })
      await store.appendAudit('launch_failed', {
        taskId: claimed.id,
        projectId: claimed.projectId,
        message
      })
      await noteFailureSafe(claimed.id, 'launch_failed')
      // D21：派发失败=终态，历史轮次若还挂着 fleet 终端一并关掉（本次新终端没起来）。
      // D22c：终态同时尽力删除提示词文件。
      await closeRecordedTerminals(claimed.id, {
        context: 'launch_failed',
        cleanupPromptFile: true
      })
      summary.launchFailed++
    }
  }

  /**
   * 读时间线判定续跑（planResumeDispatch 的 store 侧包装）：store 缺 listEvents 或读失败时
   * 一律返回 null（按普通派发处理）——续跑是优化路径，绝不能因为探测失败把派发本身搞挂。
   * @param {TaskRow} claimed
   * @returns {Promise<ReturnType<typeof planResumeDispatch>>}
   */
  async function planResume(claimed) {
    if (typeof store.listEvents !== 'function') {return null}
    try {
      return planResumeDispatch(await store.listEvents(claimed.id))
    } catch {
      return null
    }
  }

  /**
   * 该任务当前未收口 run 的 run_id（F-601 事件按 run 查询的盖章来源）：claimNextQueued 认领时
   * 已在 store 自动开一行 runs，这里读回来给 'launched' 事件盖归属——payload 里的 runId 是
   * runner 返回的 workspaceId，和 store 的 run 不是一回事。store 缺 listRuns（内存桩/旧 fake）
   * 或读失败 → null（事件不归属，不虚造 run）。
   * @param {string} taskId
   * @returns {Promise<string|null>}
   */
  async function currentRunId(taskId) {
    if (typeof store.listRuns !== 'function') {return null}
    try {
      const open = (await store.listRuns(taskId)).find((r) => r.finishedAt === null)
      return open?.runId ?? null
    } catch {
      return null
    }
  }

  /**
   * D21：best-effort 关闭任务已记录的 fleet 终端（只关插件自己开的；宿主补的裸主终端不在插件
   * 关闭白名单，也不在时间线 paneKey 里，天然不会被碰到）。paneKey 唯一来源是时间线 launched
   * 事件（collectLaunchedPaneKeys），exclude 用来保住「本轮新终端」。仅当 runner 实现了可选方法
   * closeTaskTerminals 时生效——缺省时什么也不做（调度器此前本就不关终端，保持旧行为）。
   * 永不抛错：失败只落审计，绝不影响已生效的迁移/已经起来的本轮 agent。
   * @param {string} taskId
   * @param {{ exclude?: string[], context?: string, cleanupPromptFile?: boolean }} [opts]
   *   cleanupPromptFile：终态收口时顺带删除 D22c 的提示词文件（删除失败只吞，不影响收口）。
   */
  async function closeRecordedTerminals(
    taskId,
    { exclude = [], context, cleanupPromptFile = false } = {}
  ) {
    // D22c：先做文件清理再判关闭通道——runner 没有 closeTaskTerminals 时也照样清理。
    if (cleanupPromptFile) {
      await removeDispatchPromptFile(fleetDispatchPromptPath(taskId), { fs: fsDeps })
    }
    if (typeof runner.closeTaskTerminals !== 'function') {return}
    let events
    try {
      events = await store.listEvents(taskId)
    } catch {
      return
    }
    const paneKeys = collectLaunchedPaneKeys(events, { exclude })
    if (paneKeys.length === 0) {return}
    const task = (await store.getTask?.(taskId)) ?? { id: taskId }
    let outcome
    try {
      outcome = await runner.closeTaskTerminals(task, { paneKeys })
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : String(cause)
      outcome = { closed: [], failed: paneKeys.map((paneKey) => ({ paneKey, reason })) }
    }
    const closed = Array.isArray(outcome?.closed) ? outcome.closed : []
    const failed = Array.isArray(outcome?.failed) ? outcome.failed : []
    const detail = {
      taskId,
      closed: closed.length,
      ...(context ? { context } : {}),
      ...(closed.length > 0 ? { terminals: closed } : {}),
      ...(failed.length > 0 ? { failed } : {})
    }
    try {
      if (closed.length > 0) {await store.appendAudit('task.terminals_closed', detail)}
    } catch {
      // 审计失败不影响收口/派发。
    }
    try {
      if (failed.length > 0) {await store.appendAudit('task.terminal_close_failed', detail)}
    } catch {
      // 同上。
    }
  }

  /**
   * 走 RunnerPort.resume 续跑（F-206 × E6）。成功返回 true（已写 launched + audit('resume')，
   * 调用方跳过 launch）；抛错返回 false。
   * - 人工路（answered / resumed_by_user）：false 之后调用方回落到全量 launch，记
   *   `resume_fallback_launch` 审计（既有口径，代价是可能拿到一棵宿主改名后缀的新树）。
   * - 超时路（plan.auto）：false 之后调用方只会**带着 reuseWorkspaceId 重开同一棵树**，绝不新建，
   *   所以这条审计记成 `auto_resume_reuse_degraded`（「回退 launch」这个名字在这里是假的）。
   * 入参形状是 runner 侧共用的契约（不许改）：任务行 + 续跑定位三元组 + 答复正文。
   * - text 只在入队 transition 的 detail.text 有非空内容时带（failed→queued 人工重试）；
   *   'answered' 路径的文本已经由 task-actions terminal.sendText 注入旧终端（见 injectOrAnswer），
   *   它的 transition 不带 detail.text，所以这里天然不会二次注入。
   * - 超时轮没有人工答复，用 AUTO_RESUME_CONTINUE_TEXT 顶上——无头续跑必须有新一轮输入，
   *   缺 text 会被 runner 直接抛掉（不是回退任务 prompt）。
   * - 缺 text 时**不带这个键**（而不是空串）：空串会被当成有效答复拼进命令行。
   * 记账（launched/audit/resumedCount）失败不回滚续跑：agent 已在跑，吞掉即可，与 launch 分支同口径。
   * @param {TaskRow} claimed
   * @param {NonNullable<ReturnType<typeof planResumeDispatch>>} plan
   * @param {{ resumed: number }} summary
   * @returns {Promise<boolean>}
   */
  async function resumeClaimed(claimed, plan, summary) {
    const text = plan.text ?? (plan.auto === true ? AUTO_RESUME_CONTINUE_TEXT : null)
    let result
    try {
      result =
        (await runner.resume({
          ...claimed,
          // D33：续跑命令与首发同一口径——交给 runner 的就是真正会拼进 `-m` 的那个值。
          ...(isHeadlessAgentKind(claimed.agentKind)
            ? { model: headlessModelArg(cfg.headlessModel) }
            : {}),
          sessionId: plan.sessionId,
          ...(plan.workspaceId !== null ? { workspaceId: plan.workspaceId } : {}),
          ...(plan.paneKey !== null ? { paneKey: plan.paneKey } : {}),
          ...(text !== null ? { text } : {})
        })) ?? {}
    } catch (err) {
      try {
        await store.appendAudit(
          plan.auto === true ? 'auto_resume_reuse_degraded' : 'resume_fallback_launch',
          {
            taskId: claimed.id,
            projectId: claimed.projectId,
            sessionId: plan.sessionId,
            ...(plan.workspaceId !== null ? { workspaceId: plan.workspaceId } : {}),
            reason: err?.message ?? String(err)
          }
        )
      } catch {
        // 回退审计失败不影响回退本身（调用方按 plan.auto 决定重开原树或回落 launch）。
      }
      return false
    }
    // 人工续跑计入 resumed_count（决议 29 ③ 的拍板方向：重试就是「又跑了一轮」，与超时自动续跑同口径）。
    // WHY 放在 resume 成功之后：回退 launch 的那次不算续跑（launch 分支不 bump，避免一次派发记两笔）。
    // 注意它同时吃 F-301 的自动续跑预算（autoResumeMax），人工答复多了就再无自动续跑额度——这是有意的。
    // 超时轮不 bump：enforceTimeouts 在入队那一刻已经 bump 过，这里再 bump 就是两轮记一笔。
    let resumedCount = null
    try {
      if (typeof store.bumpResumedCount === 'function' && plan.auto !== true) {
        resumedCount = await store.bumpResumedCount(claimed.id)
      }
    } catch {
      // 计数写不进不影响「会话已续跑」这个事实（看板少一格统计而已）。
    }
    // resume 复用同一 workspace（runId 不变）；paneKey 是 agent.resume 新开的终端 id，
    // sessionId 原样带下去——下一次 paused→answered→queued 的续跑判据读的就是这条 launched。
    // D84：`resumed: true` 是**锚点契约**（见 runner-contract 文件头）——runner 与下面的
    // captureHeadlessSessionId 据此区分「首轮 launch 的正常会话补记」与「续跑轮观测到新会话」，
    // 后者是 CLI 没接上原会话的证据，绝不能被写成下一轮的续跑锚点（真机 T-126 的 EV 8591）。
    const newPaneKey = result.paneKey ?? plan.paneKey ?? null
    try {
      await store.appendEvent(
        claimed.id,
        'launched',
        {
          runId: result.runId ?? plan.workspaceId ?? null,
          paneKey: newPaneKey,
          sessionId: plan.sessionId,
          // E6 证据位：超时轮即使接回了原会话，「没建工作树」这件事也要能被事后单独查出来
          // （人工续跑本来就复用树，不需要这个标记）。
          ...(plan.auto === true ? { worktreeReused: true } : {}),
          resumed: true
        },
        { runId: await currentRunId(claimed.id), source: 'scheduler' }
      )
      await store.appendAudit('resume', {
        taskId: claimed.id,
        projectId: claimed.projectId,
        runId: result.runId ?? plan.workspaceId ?? null,
        sessionId: plan.sessionId,
        ...(resumedCount !== null ? { resumedCount } : {})
      })
    } catch {
      // 记账失败不改变「会话已续跑」这个事实。
    }
    // D21：续跑成功=新轮次顶替旧轮次，关掉历史 paneKey（严格排除本次新终端；即便上面记账失败，
    // 新终端也不在时间线里，靠 exclude 兜住，不会被误关）。失败只记审计，不影响本轮续跑。
    await closeRecordedTerminals(claimed.id, {
      exclude: typeof newPaneKey === 'string' && newPaneKey !== '' ? [newPaneKey] : [],
      context: 'resume'
    })
    summary.resumed++
    return true
  }

  /**
   * agent 状态变化 → store 动作，映射表见 AGENT_EVENT_MAP。
   * 迁移到 failed 的自动收口（agent_error）顺路走熔断记账（F-306 noteFailureSafe）。
   * @param {{ taskId: string, state: string, payload?: object, detail?: object }} event
   *   detail：调用方补充进 transition meta 的字段（D17 带 outcome 原值），与 agentState/payload 并列。
   * @returns {Promise<boolean>} true = 实际写入了 store；false = 忽略
   *   （taskId 不存在 / state 未知 / 目标迁移非法，如陈旧乱序事件）。
   */
  async function handleAgentEvent(event) {
    if (!event || typeof event.taskId !== 'string' || typeof event.state !== 'string') {return false}
    const mapping = AGENT_EVENT_MAP[event.state]
    if (!mapping) {return false}
    const task = await store.getTask(event.taskId)
    if (!task || task.status === mapping.to) {return false}
    if (!canTransition(task.status, mapping.to)) {return false}
    await store.transitionTask(task.id, mapping.to, {
      reason: mapping.reason,
      actor: 'scheduler',
      detail: {
        agentState: event.state,
        payload: event.payload ?? null,
        ...(event.detail !== null && typeof event.detail === 'object' ? event.detail : {})
      }
    })
    if (mapping.to === 'failed') {
      await noteFailureSafe(task.id, mapping.reason)
      // D21：agent 报错收口成 failed=终态，关掉本任务全部已记录 fleet 终端（失败只记审计）。
      // D22c：终态同时尽力删除提示词文件。
      await closeRecordedTerminals(task.id, { context: mapping.reason, cleanupPromptFile: true })
      // T-149：回合耗尽这一确定形状收口后，自动抢救一次未提交的活（判据、闸门、幂、脏全在端口里）。
      await maybeAutoSalvage(task.id, event.detail)
    }
    return true
  }

  /**
   * T-149 自动抢救的调用点。**行对象重取 getTask**：内存 store 的 transitionTask 原地改行、
   * sqlite store 返回迁移前的旧引用，只有重取才能保证 status 是收口后的 failed。
   * 端口缺失即整段 no-op（不启用、不报错）；端口抛错一律吞掉——抢救是伴生动作，
   * 绝不能把已经生效的 failed 收口弄崩（对齐 noteFailureSafe / closeRecordedTerminals 口径）。
   * @param {string} taskId @param {unknown} evidence 本次迁移自带的取证字段（D19 的 subtype 等）
   */
  async function maybeAutoSalvage(taskId, evidence) {
    if (autoSalvage === null || typeof autoSalvage.maybeSalvageOnTurnExhaustion !== 'function')
      {return}
    try {
      const settled = (await store.getTask?.(taskId)) ?? null
      if (!settled) {return}
      await autoSalvage.maybeSalvageOnTurnExhaustion(settled, evidence)
    } catch {
      // 抢救失败不影响收口；端口自己已经把失败落进审计了。
    }
  }

  /** 启动轮询；重复调用是 no-op，dispose 后不再拉起定时器。 */
  function start(intervalMs) {
    if (disposed || timer) {return}
    const ms = Number.isFinite(intervalMs) && intervalMs > 0 ? intervalMs : cfg.tickIntervalMs
    timer = setInterval(() => {
      // 定时器里的 tick 失败被吞掉：轮询失败不应打崩宿主进程；要感知错误请自行 await tick()。
      Promise.resolve(tick()).catch(() => {})
    }, ms)
  }

  /** 停止轮询并清理定时器；之后仍可再次 start。 */
  function stop() {
    if (timer) {
      clearInterval(timer)
      timer = null
    }
  }

  /** 停止并禁用：dispose 后 start 是 no-op。 */
  function dispose() {
    disposed = true
    stop()
  }

  return { tick, start, stop, handleAgentEvent, ingestTaskEvents, ingestHeadlessResult, dispose }
}
