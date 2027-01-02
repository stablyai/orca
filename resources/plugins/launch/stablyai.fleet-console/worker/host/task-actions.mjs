/**
 * fleet.createTask / fleet.action 的实现（M1 派发闭环的人工入口，main.mjs 接线到 panels.handle）。
 *
 * 职责边界：
 * - 只做「校验 → store 状态机迁移/落库 → audit/intervention → 立即推一次快照」；
 *   真实派发（workspace.create 带 agent+prompt）由 scheduler 下个 tick 认领 queued 完成，
 *   本模块不直接调用 runner。
 * - inject/answer/focus 是触碰宿主终端的动作：从任务时间线最近一条 'launched' 事件取
 *   paneKey（= orca terminalId，调度器 dispatch 落库 { runId, paneKey }，见
 *   fleet-scheduler.mjs launchClaimed / orca-runner.mjs 文件头）；inject/answer 走
 *   terminal.sendText 注入，focus 走 terminal.focus 聚焦（host API ≥1.7 / capability
 *   workspace:write；窄接口缺该方法时给清晰错误，main.mjs 会给 host 补上适配方法）。
 *   例外：answer 的 failed 分支不触碰终端（进程已退出，注入会静默丢失），答复改随入队迁移落库。
 * - 状态迁移语义（approve/reject 按当前状态双关，覆盖 pending_approval 与 wait_review 两个
 *   人工关口；其余状态给清晰错误，见各分支）：
 *
 * | action  | 前置状态        | 迁移               | 备注 |
 * | ------- | --------------- | ------------------ | ---- |
 * | approve | pending_approval| → queued           | 批准派发，scheduler 下个 tick 自动派发 |
 * | approve | wait_review     | → done             | 评审通过（editor 卡片「通过」按钮） |
 * | reject  | pending_approval| → failed（note 落 detail/intervention/audit） | 驳回派发 |
 * | reject  | wait_review     | → failed           | 评审驳回 |
 * | pause   | running         | → paused           | 其他状态报清晰错误；迁移成功后关任务终端止血（F-204：runner.cancel / host.terminal.close，失败只记 audit 不回滚） |
 * | cancel  | pending_approval/queued/running/paused/wait_review | → failed（reason 'cancelled_by_user'） | 人工终止通道；状态机没有 cancelled，终态复用 failed；done/failed 不许取消（failed 走带答复重跑）。已派发过则关任务终端止血（失败只记 audit 不回滚），落 F-405 回收提示，不触发 PR/合并/删 worktree |
 * | resume  | paused/failed   | → queued           | 纯迁移 + 记账，不碰终端；scheduler 重新 claim（failed→queued 是 F-404 的人工重试入口，见 resumeTask） |
 * | inject  | 有 launched 记录 且 这一轮（同一条 `run_id` 链）还没结束 | 状态不变  | terminal.sendText 注入文本；轮次已结束（TURN_ENDED_TASK_STATUSES / 本回合 `run_id` 链上出现 TURN_ENDED_EVENT_KINDS；无 `run_id` 列才退回「最近一条 launched 之后」顺序判据）则报错拒发、不落 task.injected（F-731 × F-733） |
 * | answer  | paused          | → queued            | 先注入文本再带答复复用（重新入队，reason 'answered'） |
 * | answer  | failed          | → queued            | 不注入终端（进程已退出）：答复随 transition 的 detail.text 落库，由调度器取作新 prompt（reason 'resumed_by_user'，F-404 × F-206） |
 * | focus   | 非 pending_approval | 状态不变        | 视图动作：terminal.focus 聚焦最近 launched 的终端（F-503） |
 * | markSeen| 任意            | 状态不变            | 清 observer 的 unseen 内存标记（快照层 overlay） |
 * | salvage | failed/wait_review | **状态不变** | D46：在任务自己的工作树里把未提交改动 add+commit 到该任务自己的分支（只读 `tasks.worktree_path`，不 push、不删树；见下面 D46 段） |
 *
 * 快照推送复用 observer.emit()（全量帧 + revision 自增，桥限速兜底）；推送失败不影响动作本身。
 *
 * 拆单（F-106）：fleet.createTask 额外接受 `dependsOn: string[]`（上游任务 id 列表）与
 * `parentTaskId: string`（父任务，血缘标签）。本层做形状与引用存在性校验（缺哪个 id 就点名
 * 哪个），落库后写一条 kind='dependency' 的时间线事件供看板与 why 溯源使用；自引用与环由
 * store 在同一事务里拒绝（新任务 id 到落库时才知道）。真正的「依赖全部 done 才派发」门控在
 * store.claimNextQueued 里，本模块不参与调度。
 *
 * PR 通道（WP3.4 fork+PR，实现见 worker/github/pr.mjs）：approve 的 wait_review→done 分支
 * （评审通过）在状态迁移成功后尝试创建 PR——按 projectId 查**生效映射**（D45：store KV 的运行期
 * 覆盖 ∪ 本文件转出的 `PR_PROJECT_MAP` 兜底默认，见 worker/host/pr-map.mjs）得 upstream/fork/base，
 * head 分支取 `tasks.branch`（宿主 workspace.create 的返回值，D73），缺失才按模板回退推导；
 * token 经 deps.githubTokenProvider
 * 运行时注入。PR 只是他律的伴生动作：迁移已成功，任何 PR 失败（闸门关闭/未知项目/缺 token/缺
 * worktreePath/push 失败/HTTP 错误）都不让 approve 失败，只记 intervention + audit（跳过原因带
 * `code` 分层：见 PR_SKIP_CODES），并在返回结果里带 prError；成功则调 store.setTaskReview(taskId,
 * { prUrl })（并行智能体按固定签名落地）并在返回结果里带 prUrl/prNumber。
 * D38：「项目不在映射里、跳过建 PR」这一条分支上额外落时间线事件 kind='merge_pending'（见
 * recordMergePendingEvent）——approve 没有合入语义，改动还等人工 merge，这里只把它写到评审面上。
 *
 * D46 salvage（抢救未提交改动，实现层 worker/host/worktree-salvage.mjs）：failed 常常是「活干完了但
 * 没提交」——agent 撞回合上限/被杀时手改的东西还留在工作树里，而 §37 已取证重派既不复用也不会删除
 * 同名残留工作树（宿主加 `-N` 后缀另开目录与分支），于是那份改动留在一个库里没有记录指向的目录里
 * 烂掉。本动作把「先抢救、再重跑」变成插件自己能保证的顺序，四条边界：
 * - **路径只从库里来**：worktree 一律取 `tasks.worktree_path`（store 行的 worktreePath），动作
 *   payload 里没有路径位，传了也不看——这是这条线上唯一会**写**工作树的直连点，越界一次就是往
 *   别人的目录里落 commit。
 * - **只 add + commit**：不 push、不 merge、不删工作树、不改分支名、不动 git config/remote；
 *   add/commit 是第 5 个 worker 直连 git 点，受 `allowLocalDirectGit` 闸门管（闸门在实现层判，
 *   关掉时抛可读拒绝文案，见 direct-git-policy.mjs 头部的清单）。
 * - **状态不变**：抢救与状态机无关——failed 抢完还是 failed（要不要重跑是 resume 的事），
 *   wait_review 抢完也不会退回；done 不放开（人工已按当时的分支内容放行，再落一笔提交会让
 *   已通过的内容发生变化，取证与判定见审计 §39）。commit 失败（钩子拦、index.lock、权限）只记审计 + 时间线事件
 *   + 抛错，绝不 transitionTask。
 * - **幂等**：干净工作树返回「无可抢救改动」，不产生第二笔空 commit（实现层永不带 --allow-empty）。
 *
 * D49 入参键名闭集（见 ACTION_PAYLOAD_KEYS / assertKnownActionKeys）：真机 EV 5229 的证据是
 * 主会话发 `{action:'reject', taskId:'T-108', reason:'…'}`（契约要 `payload.note`）却拿到 `ok:true`，
 * 库里落 `detail:{note:null}`——评审人写的理由整段消失，既没拒绝也没告警。对「记录人为什么放行/
 * 打回」这个面这是最不该有的失败模式，于是本层把入参收成闭集：未知顶层键与未知 payload 键一律
 * **拒绝执行**并给出该 action 实际接受的键名。三条判定：
 * - **不做静默别名**（静默宽容就是本缺陷的成因）：`reason` 只用来在错误文案里指路，值不采信。
 * - **「没写理由」与「键名拼错」在持久面上是两种形态**：前者照常迁移、`detail.note` 为 null；
 *   后者根本不落任何记录（状态未变，why 链读不到一条「理由为空的驳回」）。
 * - 错误消息只点名**键名**、绝不回显任何值（既有脱敏口径；payload 里可能出现凭据类内容）。
 *
 * F-101 brief 文件：`briefPath`（workspace 根相对路径或绝对路径）在本层读成文本，按
 * 「--- brief: <绝对路径> ---」追加到 prompt 末尾落库——派发路径只搬运 TaskRow.prompt，追加在
 * 这里才能让 agent 真的看到 brief；audit 的 task.created 带 briefPath/briefBytes。
 * F-103 幂等：调用方没给 idempotencyKey 时按任务身份派生稳定键（见 deriveIdempotencyKey），
 * 命中已有键记一条 `task.dedupe_hit` 审计并返回已有 taskId，不再建第二个任务。
 */

import { createHash } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { promises as nodeFsPromises } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'

import { buildPrBody, clampPrTitle, createPullRequest, parseIssueRef } from '../github/pr.mjs'
import { defaultDirectGitPolicy } from './direct-git-policy.mjs'
import { PR_PROJECT_MAP, createPrMapStore } from './pr-map.mjs'
import { recycleHint } from '../surface/cleanup.mjs'
import { SALVAGE_EVENT_KIND } from './worktree-salvage.mjs'
import {
  lastLaunchedEvent as findLastLaunchedEvent,
  lastLaunchedIndex as findLastLaunchedIndex
} from './launch-anchor.mjs'
import { applyBranchTemplate, resolveFleetHookConfig } from '../hooks/fleet-hooks.mjs'
import {
  collectLaunchedPaneKeys,
  fleetDispatchPromptPath,
  removeDispatchPromptFile
} from './orca-runner.mjs'
import { canTransition, normalizeDependsOn } from '../../shared/fleet-core.mjs'

/** D46 抢救时间线事件的 kind（实现层 worktree-salvage.mjs 定义，这里转出给测试与编辑器同源引用）。 */
export { SALVAGE_EVENT_KIND }

/**
 * fleet.createTask 允许的 agentKind：TUI 目录原生 qoder/qoder-cn/claude-code（tui-agent-config.ts）
 * + qoder-cli 无头底座（F-203，orca-runner.isHeadlessAgentKind 路由）。
 *
 * D58：这是 agentKind 的**唯一闭集**——脏值一旦进库就会被当成底座路由依据（`isHeadlessAgentKind`
 * 不命中即走底座 A），而 §44 那类 launch_failed 没有补救出口，只能在创建这一刻拦住。
 *
 * WHY 常量放在本文件、不上收 shared：`fleet-core.mjs` 与 `fleet-protocol.mjs` 是禁改契约文件
 * （面板/编辑器/调度器都按它们对形状，改动要走人工放行且会波及全线）。而且这个集合的成立理由
 * 属**实现层知识**——成员逐条来自 orca 宿主的 TUI agent 目录与 CLI 可执行名，随宿主版本变；
 * 放进协议层等于让跨进程契约去背宿主目录，下一次宿主加 agent 就得先改协议。
 */
export const CREATE_AGENT_KINDS = Object.freeze(['qoder', 'qoder-cli', 'claude-code', 'qoder-cn'])
/** 默认智能体：QoderCli（用户已把 QoderCli 设为默认，不再默认 claude-code）。 */
export const DEFAULT_CREATE_AGENT_KIND = 'qoder'
/** 默认护栏秒数（与 scheduler DEFAULT_SCHEDULER_CONFIG.timeoutSec 一致）。 */
export const DEFAULT_CREATE_TIMEOUT_SEC = 1800
/** terminal.sendText 的 text 上限（orca host call 契约 1..4096，orca-host.mjs terminal.sendText 行）。 */
export const ACTION_TEXT_MAX = 4096
/**
 * brief 文件的字节上限（UTF-8，stat 判定，超限不读内容）。取 64KiB：与 git-diff 单页、桥入参
 * 同一量级，一份 issue 说明写得完、又不至于把整份设计文档塞进每条 prompt。
 */
export const BRIEF_MAX_BYTES = 64 * 1024
/** brief 相对路径的候选根数量上限（workspace 行可能很多，逐个 stat 要有预算）。 */
export const BRIEF_ROOT_MAX = 8
/** F-103 去重命中的审计 kind：验收「audit 记一次去重」的字面落点（不是从 UNIQUE 键命中反推）。 */
export const DEDUPE_AUDIT_KIND = 'task.dedupe_hit'
/** D38「合入需人工」时间线事件的 kind（编辑器标签见 board 的 EVENT_KIND_LABELS）。 */
export const MERGE_PENDING_EVENT_KIND = 'merge_pending'

/**
 * F-731 §2.1：「这一轮已经结束」的任务状态集合——inject 对这些状态发 sendText 只会静默丢失。
 * 成员取自 TASK_STATUSES（shared/fleet-core.mjs）里除放行的 running / queued / paused 之外的全部：
 * pending_approval（还没派发，谈不上有活着的回合）、wait_review / done / failed（回合已收口）。
 * 立项 brief 另列的 launch_failed / cancelled **不是任务状态**（是 transition reason，库里落的是 failed），
 * 所以不在这里。单点定义，别在函数里散着写字面量。
 */
export const TURN_ENDED_TASK_STATUSES = Object.freeze([
  'pending_approval',
  'wait_review',
  'done',
  'failed'
])

/**
 * F-731 §2.1：时间线上算「这一轮已经收口」的事件 kind 集合（F-733 起按 **本回合 `run_id` 链**命中，
 * 取不到 `run_id` 列才退回「最近一条 launched **之后**出现」的顺序兜底判据）。
 * headless_result 是无头回合的终行（runner 收口时落库，消费侧见 worker/main.mjs findRoundHeadlessResult）——
 * 它一出现 pane 里的进程就退出了，之后的 sendText 进的是一个死终端（现证 T-177：#14489 之后连发两次
 * inject 都回 ok:true，一个字都没送达）。
 */
export const TURN_ENDED_EVENT_KINDS = Object.freeze(['headless_result'])

/**
 * base（worktree 起点 ref）长度上限。宿主 workspace.create schema 是 ≤1024，但那是 transport
 * 兜底、不是语义上限：真实 ref 远短于此（完整 SHA 40、常规分支名 <100、带 ~n/^n 修订也 <120），
 * 取 200——与 title 同界，宽松不误伤，同时把可进 git 参数位/审计日志的字符串压到最小面。
 */
export const BASE_MAX_LEN = 200
/** ref 本体字符白名单：字母数字与 git ref 语法允许的 . _ @ / -（~ ^ 单独走修订后缀通道）。 */
const BASE_REF_BODY_RE = /^[A-Za-z0-9._@/-]+$/
/** 整体形状：ref 本体 + 至多一个 ~n/^n 修订后缀。 */
const BASE_REF_RE = /^([^~^]+)(?:([\^~][0-9]+))?$/

/**
 * base 入参校验（PRD §4 隔离：worktree 起点必须可预期，不能由面板入参携带路径穿越/选项注入
 * 直达 git 层——F-305 钩子会把 task.base 原样填进宿主 workspace.create 的起点 ref）。
 *
 * 放行：分支/标签/远程跟踪 ref（含 `/`，如 release/1.2）、完整/缩写 commit SHA、HEAD，以及
 * 至多一个 `~n`/`^n` 修订后缀（^0/^{} 之类剥皮语法与 `:` tree 取值、`@{...}` reflog 展开一律
 * 拒绝——它们要么超出「起点 ref」语义，要么能把取值范围指到任意对象/路径）。
 * 拒绝：空串（留空请省略字段，避免 '' 落库后被下游当合法值）、前后含空白/任何控制字符（NUL
 * 同通道拒绝）、以 `-` 开头（git 选项注入）、`..` 序列（既是路径穿越原料也是 git 区间语法）、
 * 反斜杠（Windows 路径分隔）、`:`、`@{`、glob 等白名单外字符（`ref'"; DROP` 这类引号注入随
 * 白名单自然拒绝）、ref 本体非法形态（`//` 连续分隔、首尾 `/`、`.` 开头段、`.` 结尾、`.lock`
 * 结尾——这些 git 侧本就不接受，提前响亮报错省一次远程失败）。
 *
 * 长度判定先于字符判定（超长串不做正则），错误文案带字段名与期望形状，值经 JSON.stringify
 * 截断展示，防控制字符回显污染日志。
 * @param {string} value @returns {string} 原值（不 trim、不改写）
 */
export function validateBaseRef(value) {
  const shown = JSON.stringify(String(value).slice(0, 60))
  if (value === '') {
    throw new Error(
      `fleet.createTask: base 不能是空串（需是 1..${BASE_MAX_LEN} 字符的 git 起点 ref：分支/标签/commit/HEAD，可带至多一个 ~n/^n 修订后缀；留空请用缺省即省略该字段）`
    )
  }
  if (value.length > BASE_MAX_LEN) {
    throw new Error(
      `fleet.createTask: base 超过 ${BASE_MAX_LEN} 字符上限（需是 1..${BASE_MAX_LEN} 字符的 git 起点 ref：分支/标签/commit/HEAD，可带至多一个 ~n/^n 修订后缀）`
    )
  }
  // 控制字符（含 NUL）与任何空白（\x20 起）：git ref 通篇不允许，带空白的也不可能是合法起点。
  if (/[\x00-\x20\x7f]/.test(value)) {
    throw new Error(
      `fleet.createTask: base 含空白或控制字符（需是 1..${BASE_MAX_LEN} 字符的 git 起点 ref：分支/标签/commit/HEAD，可带至多一个 ~n/^n 修订后缀）：${shown}`
    )
  }
  if (value.startsWith('-')) {
    throw new Error(`fleet.createTask: base 不能以 "-" 开头（会被 git 当作命令行选项）：${shown}`)
  }
  if (value.includes('..')) {
    throw new Error(
      `fleet.createTask: base 不能含 ".."（路径穿越/git 区间语法，起点 ref 必须是可预期的单点）：${shown}`
    )
  }
  if (value.includes('\\')) {
    throw new Error(`fleet.createTask: base 不能含反斜杠（Windows 路径分隔，穿越原料）：${shown}`)
  }
  if (value.includes(':')) {
    throw new Error(
      `fleet.createTask: base 不能含 ":"（tree/path 取值与 完整对象 id 语法，超出起点 ref 语义）：${shown}`
    )
  }
  if (value.includes('@{')) {
    throw new Error(
      `fleet.createTask: base 不能含 "@{"（reflog 展开语法可指向任意历史对象）：${shown}`
    )
  }
  const m = BASE_REF_RE.exec(value)
  if (!m) {
    throw new Error(
      `fleet.createTask: base 的修订后缀非法（至多一个 ~n 或 ^n，n 为数字，其余位置只允许 A-Za-z0-9._@/-）：${shown}`
    )
  }
  const [, body] = m
  if (!BASE_REF_BODY_RE.test(body)) {
    throw new Error(
      `fleet.createTask: base 含白名单外字符（只允许分支/标签/commit/HEAD 形态：A-Za-z0-9._@/- 加至多一个 ~n/^n 修订后缀）：${shown}`
    )
  }
  // git check-ref-format 的形态约束（仅对 ref 本体生效；40 位 SHA 也在此通道内，判定无差别安全）。
  if (body.includes('//') || body.endsWith('/') || body.endsWith('.') || body.endsWith('.lock')) {
    throw new Error(
      `fleet.createTask: base 不是 git 可接受的 ref 形态（禁止 "//"、结尾 "/"、结尾 "."、结尾 ".lock"）：${shown}`
    )
  }
  for (const seg of body.split('/')) {
    if (seg.startsWith('.')) {
      throw new Error(
        `fleet.createTask: base 的层级不能以 "." 开头（git check-ref-format）：${shown}`
      )
    }
  }
  return value
}

/** 动作白名单（导出给测试钉「每个动作都在 ACTION_PAYLOAD_KEYS 里有闭集条目」这条完整性）。 */
export const KNOWN_ACTIONS = Object.freeze([
  'approve',
  'reject',
  'inject',
  'answer',
  'pause',
  'resume',
  'cancel',
  'focus',
  'markSeen',
  'salvage'
])

/**
 * D49：`fleet.action` 的入参闭集。**按语义分组**，不是一张按动作摊开的大杂烩表——同一组共享
 * 同一条理由，改组不会漏改某个动作。
 * - 评审说明类（approve/reject）：只有 `note`，一条给人看的放行/打回理由。
 * - 终端文本类（inject/answer）：只有 `text`，要注入到 tty 的正文。
 * - 无入参类（pause/resume/cancel/focus/markSeen/salvage）：状态迁移或视图动作，参数一律从
 *   任务记录与时间线来；`salvage` 尤其没有路径位（传了也不看是旧的宽容行为，现在直接拒绝）。
 */
const REVIEW_NOTE_KEYS = Object.freeze(['note'])
const TERMINAL_TEXT_KEYS = Object.freeze(['text'])
const NO_PAYLOAD_KEYS = Object.freeze([])

/** action → 该 action 接受的 payload 顶层键（闭集，未知键一律拒绝）。 */
export const ACTION_PAYLOAD_KEYS = Object.freeze({
  approve: REVIEW_NOTE_KEYS,
  reject: REVIEW_NOTE_KEYS,
  inject: TERMINAL_TEXT_KEYS,
  answer: TERMINAL_TEXT_KEYS,
  pause: NO_PAYLOAD_KEYS,
  resume: NO_PAYLOAD_KEYS,
  cancel: NO_PAYLOAD_KEYS,
  focus: NO_PAYLOAD_KEYS,
  markSeen: NO_PAYLOAD_KEYS,
  salvage: NO_PAYLOAD_KEYS
})

/** fleet.action 的顶层入参键闭集：除这三项之外没有别的口子。 */
export const ACTION_TOP_LEVEL_KEYS = Object.freeze(['action', 'taskId', 'payload'])

/**
 * 已知的高频错键 → 正确键名（**只用于把错误文案写清楚，绝不做静默别名**）。
 * 真机证据：主会话发 `{action:'reject', taskId:'T-108', reason:'…'}`，契约要的是 `payload.note`，
 * 结果 `ok:true` 而 EV 5229 落 `detail:{note:null}`——评审人写的理由整段消失。静默宽容正是这个
 * 缺陷的成因，所以这里认出 `reason` 也只用来指路，不改写、不采信它的值。
 */
const MISUSED_KEYS = Object.freeze({ reason: 'note' })

/** 错误消息里点名未知键时，值的形状说明（只报类型/长度，绝不回显内容——可能带凭据）。 */
function keyList(keys) {
  return keys.map((key) => `"${key}"`).join('、')
}

/**
 * 认错键的指路文案：只有该动作的闭集里**确实有**那个正确键时才指路，否则宁可不指
 * （给 inject 说「reason 在这儿叫 payload.note」是把人往更深的坑里带）。
 * @param {string[]} unknown
 * @param {string[]} accepted
 */
function misuseHint(unknown, accepted) {
  return unknown
    .filter((key) => MISUSED_KEYS[key] !== undefined && accepted.includes(MISUSED_KEYS[key]))
    .map(
      (key) =>
        `你想写的「${key}」在这个动作上叫 payload.${MISUSED_KEYS[key]}（值不会被采信，只用来指路）。`
    )
    .join('')
}

/** 该 action 的 payload 键闭集的人话描述。 */
function acceptedPayloadText(name) {
  const accepted = ACTION_PAYLOAD_KEYS[name]
  return accepted.length === 0 ? '不接受任何键' : `只接受 ${accepted.join('、')}`
}

/**
 * 入参键名闭集校验（D49）。只读**键名**，绝不回显任何值：payload 里可能出现凭据类内容
 * （既有脱敏口径），而错误消息会进看板与日志。
 *
 * 顺序：顶层键 → payload 形状 → payload 键。全部在 `store.getTask` 之前完成（与既有的
 * action 名 / taskId 校验同处），因此未知键不会先产生一次无谓的读库，也不会把「你拼错了」
 * 误报成「任务不存在」。
 * @param {string} name action 名
 * @param {object} params fleet.action 入参
 * @returns {object} 校验通过的 payload（缺省即空对象）
 */
function assertKnownActionKeys(name, params) {
  const unknownTop = Object.keys(params).filter((key) => !ACTION_TOP_LEVEL_KEYS.includes(key))
  if (unknownTop.length > 0) {
    throw new Error(
      `fleet.action ${name}: 入参有未知顶层键 ${keyList(unknownTop)}——fleet.action 只接受 ${ACTION_TOP_LEVEL_KEYS.join('、')}，${name} 的 payload ${acceptedPayloadText(name)}。${misuseHint(unknownTop, ACTION_PAYLOAD_KEYS[name]) 
        }本次动作已拒绝执行：任务状态未变，也不会落下一条理由凭空消失的记录`
    )
  }
  const raw = params.payload
  if (raw === undefined || raw === null) {return {}}
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(
      `fleet.action ${name}: payload 必须是对象或省略（收到 ${Array.isArray(raw) ? 'array' : typeof raw}），` +
        `${name} 的 payload ${acceptedPayloadText(name)}`
    )
  }
  const accepted = ACTION_PAYLOAD_KEYS[name]
  const unknown = Object.keys(raw).filter((key) => !accepted.includes(key))
  if (unknown.length === 0) {return raw}
  throw new Error(
    `fleet.action ${name}: payload 有未知键 ${keyList(unknown)}——${name} 的 payload ` +
      `${acceptedPayloadText(name)}。${misuseHint(unknown, accepted)}` +
      `本动作不做静默别名：未知键的值既不会被改写，也不会被记成空理由，因此本次已拒绝执行` +
      `（任务状态未变，没有落下 note:null 这种「理由凭空消失」的形态）`
  )
}

/**
 * `fleet.createTask` 的入参键闭集——**键集的单一事实**（F-736）：`createTask` 体内的逐键读取、
 * 上面的 JSDoc，以及 `worker/surface/commands.mjs` 的 `COMMAND_ARGS.newTask` 都以它为准，
 * 别再手抄第二张清单（两处清单迟早漂移）。逐键语义写在 `createTask` 体内，一律「省略或 `null`
 * = 这一项没给」，所以这里**只校键名，绝不校键值**——`params.X !== undefined && params.X !== null`
 * 这类判据是既有契约，顺手收紧值口径会把它破掉。
 * 起因：`{maxTurn: 400}`（少一个 s）旧代码连看都不看，会以默认 maxTurns 建单并照常派发，返回体
 * 一路 `ok`——拼错的键静默消失，跑几十分钟才发现额度不是你要的。
 */
export const CREATE_TASK_PARAM_KEYS = Object.freeze([
  'title',
  'prompt',
  'projectId',
  'agentKind',
  'base',
  'timeoutSec',
  'maxTurns',
  'budgetUsd',
  'briefPath',
  'idempotencyKey',
  'dependsOn',
  'parentTaskId'
])

/**
 * 未知入参键即拒（F-736）：形状照 `fleet.recycle` 的 `assertRecycleParamKeys`（F-734）——点名
 * **每一处**未知键（去重 + 字典序，与书写顺序无关）、回显允许清单、抛在任何 store 写入 /
 * `appendAudit` / 幂等键派生之前。只读键名，绝不回显值：错误消息会进看板与日志，沿用 D49 脱敏口径。
 * @param {Record<string, unknown>} params 已归一的入参对象
 */
function assertCreateTaskParamKeys(params) {
  const unknown = [
    ...new Set(Object.keys(params).filter((key) => !CREATE_TASK_PARAM_KEYS.includes(key)))
  ].sort()
  if (unknown.length === 0) {return}
  throw new Error(
    `fleet.createTask: 未知入参 ${keyList(unknown)}——fleet.createTask 只接受 ` +
      `${CREATE_TASK_PARAM_KEYS.join('|')}，未创建任务`
  )
}

/**
 * D46 salvage 允许的前置状态。**刻意不看状态机迁移**（抢救不改状态），判据是「还有没有人在写
 * 这棵工作树」+「这条分支的内容是否已被人工放行」：
 * - `failed`：主场景（撞回合上限/被杀，活没提交）。
 * - `wait_review`：agent 说完了但提交漏了/只提交一半是真机常态（D36 的 T-95 就是收口 94 秒后才
 *   commit），评审面上看到「另有 N 个未提交改动」时要有工具而不是手工补。
 * - **`done` 不放开**（取证后的判定，见审计 §39）：done 是「人工已按当时的分支内容放行」的存档态，
 *   再落一笔提交会让已通过的内容发生变化，看板上读成「通过后又有改动」；真漏了改动该重开任务或
 *   人工在工作树里提交，而不是让插件往已放行的分支上追加。看板因此也不给 done 卡片动作按钮。
 * 拒绝 `running`（agent 还在写，抢它的树是竞态）、`paused`（终端里的进程还活着，同 running）、
 * `pending_approval`/`queued`（还没派发，根本没有工作树）。
 */
export const SALVAGE_STATUSES = Object.freeze(['failed', 'wait_review'])

/** cancel 允许的前置状态：全部能合法迁到 failed（canTransition 在迁移前再判一次）。 */
const CANCELLABLE_STATUSES = Object.freeze([
  'pending_approval',
  'queued',
  'running',
  'paused',
  'wait_review'
])

/**
 * fork+PR 的项目映射（PRD WP3.4 上游约定，2026-12）：项目键（小写）→ upstream/fork/base。
 * head 分支取 `tasks.branch`，缺失才按模板回退推导（D73）。未知项目跳过 PR 并记 intervention/audit 说明。
 * 键可以是任务里的 projectId，也可以是 observer 快照里的项目名——真机 projectId 是宿主
 * UUID（`1f60a88f-…`），只按 id 查映射在生产上永远 miss（见 prMapKeysOf）。
 *
 * D45：这份字面量从此只是**兜底默认**。真实生效映射 = `store` KV 单键 `pr_project_map` 的运行期
 * 覆盖 ∪ 它（同键运行期赢），读写与形状校验见 worker/host/pr-map.mjs；`fleet.prMap` /
 * `fleet.setPrMap` 是面板侧的两个面。这里转出默认映射只为保留既有引用名（不含运行期覆盖）。
 */
export { PR_PROJECT_MAP }

/**
 * D45：`pr.skipped` 的**分层原因码**（进 audit/intervention 的 `code` 字段）。
 * 此前只有自由文本，评审人分不清卡在哪一层——库里 46 条 `pr.skipped` 混着「没配映射」和
 * 「没配 token」两种完全不同的补救动作。闭集四值，判定顺序即优先级：
 * - `gate_closed`：`allowLocalDirectGit` 关着（这条通道本身被关掉，先于映射与令牌判，
 *   与 worker/github/pr.mjs 的「闸门先于一切校验」同口径）；
 * - `no_mapping`：项目不在生效映射里（运行期 ∪ 默认，见 pr-map.mjs）——D45 的主修对象；
 * - `no_token`：宿主加密存储里没有 `github_token`；
 * - `no_worktree`：任务行没有 worktreePath，push 无处发生；
 * - `no_head_branch`（D73）：任务行既没有宿主落库的 branch，也无法按模板回退推导（任务没建起来，
 *   常见于 taskId 缺失的脏行）——此时**绝不**造一个 `fleet-agent/agent-undefined` 之类的假名往下推。
 */
export const PR_SKIP_CODES = Object.freeze({
  gateClosed: 'gate_closed',
  noMapping: 'no_mapping',
  noToken: 'no_token',
  noWorktree: 'no_worktree',
  noHeadBranch: 'no_head_branch'
})

/**
 * D73：PR head 分支取值的两个来源，落进 audit/intervention 的 `headBranchSource`，让评审人在
 * 库里就能分辨「这是宿主返回的权威分支」还是「宿主没回、本次按模板猜的」。
 * - `host`：`tasks.branch` —— 宿主 workspace.create 的返回值（真机 106 条里 7 条带宿主自己加的
 *   `-N` 去重后缀，模板推不出来，只有这一路拿得到）；
 * - `template_fallback`：branch 缺失时按 `config.branchTemplate` 回退推导。
 */
export const HEAD_BRANCH_SOURCES = Object.freeze({
  host: 'host',
  templateFallback: 'template_fallback'
})

/**
 * D73：PR head 分支取值（纯函数，钩子与这里共用 fleet-hooks 的模板常量与展开口径）。
 * 权威值优先：`tasks.branch` 是宿主 workspace.create 的返回值，插件在宿主调用里从来不传 branch，
 * 所以宿主重名去重后的真名只存在这一列里；写死模板会让 push 指向一个本地根本不存在的分支。
 * @param {{ branch?: unknown, id?: unknown }} [task] 迁移前读到的任务行
 * @param {{ branchTemplate?: unknown }} [hookConfig] 与 createFleetHookHandlers 的 deps.config 同形状
 * @returns {{ headBranch: string|null, source: string|null }}
 */
export function resolvePrHeadBranch(task, hookConfig) {
  const row = task !== null && typeof task === 'object' ? task : {}
  const fromTask = typeof row.branch === 'string' ? row.branch.trim() : ''
  if (fromTask !== '') {return { headBranch: fromTask, source: HEAD_BRANCH_SOURCES.host }}
  const { branchTemplate } = resolveFleetHookConfig(
    hookConfig !== null && typeof hookConfig === 'object' ? hookConfig : {}
  )
  const derived = applyBranchTemplate(branchTemplate, row.id)
  if (derived.trim() === '') {return { headBranch: null, source: null }}
  return { headBranch: derived, source: HEAD_BRANCH_SOURCES.templateFallback }
}

/**
 * 迁移/注入成功后的伴生记录（intervention + audit），失败吞掉不打断动作结果
 * （对齐 main.mjs safeAudit 口径：主效果已生效，记录通道挂了不回滚）。
 * @param {string} taskId
 * @param {string} interventionKind
 * @param {object} interventionDetail
 * @param {string} auditKind
 * @param {object} auditDetail
 */
const recordSideEffects = async (
  store,
  taskId,
  interventionKind,
  interventionDetail,
  auditKind,
  auditDetail
) => {
  try {
    await store.recordIntervention?.(taskId, interventionKind, interventionDetail)
  } catch {
    // intervention 通道失败时不再尝试 audit 之外的补救；audit 独立尝试。
  }
  try {
    await store.appendAudit?.(auditKind, auditDetail)
  } catch {
    // 审计失败不影响动作结果。
  }
}

/**
 * F-405 回收提示时间线事件：任务进入 done / failed 终态时落一条 kind='recycle_hint'，
 * payload.text 复用 worker/surface/cleanup.mjs 的 recycleHint——与 fleet.cleanup 命令、
 * mini 面板 cleanupHint 同一套口径（observer.eventViewText 优先透传 payload.text，抽屉
 * 事件流零前端改动即可见）。行对象刻意重取 getTask：内存 store 的 transitionTask 原地
 * 改行、sqlite store 返回的是迁移前的旧引用，只有重取才能保证 status/worktreePath 是
 * 终态后的值；getTask 缺失再退回传入行。无 worktree 线索（回收文案拼不出来）不落事件；
 * 事件通道失败不影响动作本身（同 recordSideEffects 口径）。
 * @param {object} store @param {{ id?: string }|null|undefined} task
 */
const recordRecycleHint = async (store, task) => {
  try {
    if (!task || typeof task.id !== 'string' || task.id === '') {return}
    const row = (await store.getTask?.(task.id)) ?? task
    const text = recycleHint(row)
    if (text === null) {return}
    await store.appendEvent?.(task.id, 'recycle_hint', { text })
  } catch {
    // 时间线只是展示通道，动作结果照常。
  }
}

/**
 * D38「合入需人工」时间线事件（kind='merge_pending'）：approve 走 wait_review→done 但项目不在
 * fork+PR 映射里（跳过建 PR）时，改动既没进主线、也没有 PR 在等——只写 done 会让看板读成
 * 「已落地」（真机 T-93/T-94/T-96/T-97 全靠审核人手工 merge 补上）。本事件把「合入还等人」
 * 显记在时间线上，**只解决可见性**：插件依然不会合入主线。
 *
 * D38b：文案只陈述插件行为，绝不陈述分支状态。approve 时点本层只知道「项目不在映射里」，
 * 不知道分支与主线的祖先关系，而真实审核流是「先合入再点通过」（真机 EV 4100/4103 就是在
 * 合入后不到一分钟落下的），所以「尚未合入主线」这类断言无据，只会诱导重复 merge。
 *
 * branch / worktreePath 只取任务记录里已有的干净字段——store 行优先，缺时回看时间线最近的
 * 'launched' payload（调度器派发落库的同一份 worktree 元数据，见 fleet-scheduler.mjs）；读不到
 * 就省略该键，绝不写空串占位，也不为了分支名现算 HEAD / 新开 git 直连点（direct-git-policy 闸门）。
 * 一次 approve 落一条即够：状态机已保证 wait_review→done 只能过一次，重复审批会先报「当前状态 done
 * 不能批准」，天然不会双写；真走到第二轮（failed→resume→wait_review→approve）时再落一条才是事实。
 * 事件通道失败吞掉，不影响已生效的状态迁移（同 recordRecycleHint 口径）。
 * @param {object} store @param {{ id?: string }|null|undefined} task
 */
const recordMergePendingEvent = async (store, task) => {
  try {
    if (!task || typeof task.id !== 'string' || task.id === '') {return}
    const clean = (value) =>
      typeof value === 'string' && value.trim() !== '' ? value.trim() : null
    let branch = clean(task.branch)
    let worktreePath = clean(task.worktreePath)
    if (branch === null || worktreePath === null) {
      const events = (await store.listEvents?.(task.id)) ?? []
      for (let i = events.length - 1; i >= 0; i -= 1) {
        const payload = events[i]?.kind === 'launched' ? events[i]?.payload : null
        if (!payload) {continue}
        branch = branch ?? clean(payload.branch)
        worktreePath = worktreePath ?? clean(payload.worktreePath)
        if (branch !== null && worktreePath !== null) {break}
      }
    }
    const text =
      branch === null
        ? '本插件不会自动合入主线；若改动尚未合入，请人工 merge（任务记录里没有分支名）'
        : `本插件不会自动合入主线；若该分支尚未合入，请人工 merge ${branch}`
    await store.appendEvent?.(task.id, MERGE_PENDING_EVENT_KIND, {
      ...(branch === null ? {} : { branch }),
      text,
      reason: 'no_pr_mapping',
      ...(worktreePath === null ? {} : { worktreePath })
    })
  } catch {
    // 时间线只是展示通道，动作结果照常。
  }
}

/**
 * 评审说明的取值（approve/reject 共用）。D49 的两条判定：
 * - **省略或 null** = 评审人没写理由 → null（合法，正常落库，`detail` 里 note 为 null）。
 * - **空串** = 评审人写了但留空 → 同样 null；这与「键名拼错」是两件事，因为拼错根本走不到这里
 *   （assertKnownActionKeys 已经先拒绝，库里不会留下 note:null 的迁移可辨）。
 * - **其它类型**（数字/对象/数组）= 用错了字段形状，响亮报错。静默丢成 null 是本缺陷的失败模式，
 *   键名之外也不能留「看起来成功、理由却消失」的通道。
 * @param {{ note?: unknown }|null|undefined} payload @param {string} [scope] 报错前缀（动作名）
 * @returns {string|null}
 */
function noteOf(payload, scope = 'fleet.action') {
  const note = payload?.note
  if (note === undefined || note === null) {return null}
  if (typeof note !== 'string') {
    throw new Error(
      `${scope}: payload.note 必须是字符串（收到 ${Array.isArray(note) ? 'array' : typeof note}）——` +
        `没有理由就省略该字段或传空串，不要用其它类型`
    )
  }
  return note !== '' ? note : null
}

/**
 * F-731 §2.1：inject 动手前的「这一轮还在不在」判据。两条时间线信号**任一命中**即判轮次已结束，
 * 返回点名信号来源的诊断串；都没命中返回 null（放行，行为与今天逐字一致）。
 * 判据刻意不落在「pane 是否被 close 过」上：现证 T-177 走 agent_done→wait_review，这条路上
 * closeTaskTerminalsBestEffort 根本不会被调用（它只挂在 approve/reject/pause/cancel），
 * 用「已关」当条件会完全漏掉这一类假绿投递。
 *
 * 状态集合在前、事件信号在后，两者是「或」，而且**两条命中都报**（只报第一条会让评审看不出回合怎么判死的）：
 * 状态仍 running 而本回合已出现 headless_result（续跑中途 / 事件乱序）时**以后者为准**——回合收口那一刻
 * 进程就退出了，此时宁可响亮拒一次让人改走 reject→answer，也不再给一个「ok:true 但没人读到」的假绿
 * （静默丢的代价高于误拒一次重试）。
 *
 * F-733：事件信号的归属只认 **`run_id` 列**（`events.run_id`，store 出口投影成驼峰 `runId`，见
 * shared/fleet-protocol.mjs listEvents 契约）。一轮派发 = 一条 `run_id` 链，所以：
 * - **规则 A**（roundRunId 可用）：链上存在 TURN_ENDED_EVENT_KINDS 即命中，**不看位置**。
 *   旧判据的两个洞都在这里收口：result 之后 capture(sessionId) 会追加一条同 runId 的 launched
 *   （worker/main.mjs:786-788 明写这条边界不可靠），旧判据在此**漏判**；续跑换了 runId 而旧轮
 *   result 还挂在旧 launched 之后，旧判据在此**误判**。
 * - **规则 B**（roundRunId 取不到，历史行没盖列）：退回「最近一条 launched 之后出现过 result」的顺序判据。
 *   它存在的唯一理由是宁可多拦一次，也不要在信息不足时装作知道。
 *
 * `payload.runId` 是 orca 工作区 id（续跑契约），与 `run_id` 列**不许互换**
 * （worker/host/change-summary.mjs:293）——本判据绝不读它。
 * @param {{ status?: unknown }} task @param {Array<{ kind?: string, runId?: string|null }>|null} events 时间线旧→新
 * @param {string|null} [roundRunId] 本回合的 `run_id` 列归属；null / 非字符串 = 无从得知，走规则 B
 * @returns {string|null} 命中的信号串（多条以「；」连接）；未命中返回 null
 */
function turnEndedSignal(task, events, roundRunId = null) {
  const status = task?.status
  const hits = []
  if (typeof status === 'string' && TURN_ENDED_TASK_STATUSES.includes(status)) {
    hits.push(`当前状态 ${status} 在轮次已结束集合里`)
  }
  const list = Array.isArray(events) ? events : []
  const endedKindAt = (index) => {
    const event = list[index]
    const kind = event?.kind
    return typeof kind === 'string' && TURN_ENDED_EVENT_KINDS.includes(kind) ? kind : null
  }
  const round = typeof roundRunId === 'string' && roundRunId !== '' ? roundRunId : null
  if (round !== null) {
    for (let i = list.length - 1; i >= 0; i -= 1) {
      const kind = endedKindAt(i)
      if (kind === null || list[i].runId !== round) {continue}
      hits.push(
        `规则 A（run_id 归属）：本回合 run_id ${round} 的链上出现过 '${kind}'（回合已收口，状态 ${status} 还没跟上）`
      )
      break
    }
  } else {
    const anchor = findLastLaunchedIndex(list)
    if (anchor >= 0) {
      for (let i = anchor + 1; i < list.length; i += 1) {
        const kind = endedKindAt(i)
        if (kind === null) {continue}
        hits.push(
          `规则 B（本回合 launched 无 run_id 列，退回顺序判据）：最近一条 'launched' 之后出现过 '${kind}'（回合已收口，状态 ${status} 还没跟上）`
        )
        break
      }
    }
  }
  return hits.length > 0 ? hits.join('；') : null
}

/** 脱敏兜底：把文本里出现的 token 全部替换为 [redacted]（PR 通道错误消息落 audit/intervention 前）。 */
const redactToken = (token, text) => {
  const s = String(text ?? '')
  if (typeof token !== 'string' || token === '') {return s}
  return s.split(token).join('[redacted]')
}

/**
 * F-103 幂等键的 prompt 归一：换行/连续空格不影响「是不是同一件事」，压平后才进键。
 * @param {string} prompt @returns {string} */
function normalizePromptIdentity(prompt) {
  return prompt.trim().replace(/\s+/g, ' ')
}

/**
 * 派生幂等键（F-103「同一 brief / 同一 issue 重复派发不产生第二个任务」的键侧实现）：
 * - 标题带 issue 引用（`parseIssueRef` 与 PR 正文同源，不复制正则）时优先用
 *   `issue:<repo>#<n>`——同一 issue 是最强的任务身份，标题措辞改了也不该重派；
 *   repo 位取生效映射（D45）的 upstream（有则 owner/repo），没有映射时退 projectId（小写）。
 * - 否则 `task:<sha256>`，输入是 canonical join（NUL 分隔）的 projectId / 标题 / 归一 prompt /
 *   briefPath——同 brief 同标题重提收敛到同一任务，改标题或换 brief 就是新任务。
 * @param {{ projectId: string, title: string, prompt: string, briefPath?: string|null,
 *   repoId?: string|null }} input
 * @returns {{ key: string, source: 'issue'|'identity' }}
 */
export function deriveIdempotencyKey({
  projectId,
  title,
  prompt,
  briefPath = null,
  repoId = null
}) {
  const issue = parseIssueRef(title)
  if (issue !== null) {
    return { key: `issue:${String(repoId ?? projectId).toLowerCase()}#${issue}`, source: 'issue' }
  }
  const canonical = [
    projectId,
    title.trim(),
    normalizePromptIdentity(prompt),
    briefPath ?? ''
  ].join('\u0000')
  return {
    key: `task:${createHash('sha256').update(canonical, 'utf8').digest('hex')}`,
    source: 'identity'
  }
}

/**
 * 读 brief 文件（F-101）。
 *
 * WHY `node:fs` 而不是宿主 API：worker 侧 host call 面（.orca/types/orca-host）没有文件读取，
 * 只有 `workspace.readContext`（终端/分支上下文）与 `files.saveAs`（写出）——路径在 §4.4「本地宿主
 * 可例外，需显式开关」里属于待收口的一类，本波次只开这一处直读，错误一律走 createTask 的 legible 文案。
 * 相对路径按候选根依次试（调用方给的项目 workspace 根在前、worker cwd 在后），绝对路径直接用。
 * 大小在 stat 阶段就拒（超限不 readFile），读到的正文只进 prompt 与 audit 的字节数，不落别处。
 * @param {unknown} value briefPath 入参原样
 * @param {string[]} roots 候选根
 * @returns {Promise<{ path: string, text: string, bytes: number }|null>} null = 没传 briefPath
 */
export async function readBriefFile(value, roots = []) {
  if (value === undefined || value === null) {return null}
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(
      'fleet.createTask: briefPath 必须是非空字符串（workspace 根相对路径或绝对路径）'
    )
  }
  const raw = value.trim()
  if (raw.includes('\u0000')) {
    throw new Error('fleet.createTask: briefPath 含非法字符（NUL）')
  }
  const maxBytes = BRIEF_MAX_BYTES
  const candidates = (isAbsolute(raw) ? [raw] : roots.map((root) => joinRoot(root, raw))).slice(
    0,
    BRIEF_ROOT_MAX
  )
  let lastError = ''
  for (const path of candidates) {
    let info
    try {
      info = await stat(path)
    } catch (cause) {
      lastError = cause instanceof Error ? cause.message : String(cause)
      continue
    }
    if (info.isDirectory()) {
      throw new Error(`fleet.createTask: briefPath 指向目录而不是文件："${raw}"（${path}）`)
    }
    if (info.size > maxBytes) {
      throw new Error(
        `fleet.createTask: brief 文件超过 ${Math.floor(maxBytes / 1024)}KiB 上限（实际 ${info.size} 字节），请精简后重试："${raw}"`
      )
    }
    let text = ''
    try {
      text = String(await readFile(path, 'utf8'))
    } catch (cause) {
      throw new Error(
        `fleet.createTask: brief 文件读取失败："${raw}"（${cause instanceof Error ? cause.message : String(cause)}）`
      )
    }
    if (text.trim() === '') {
      throw new Error(`fleet.createTask: brief 文件内容为空："${raw}"（${path}）`)
    }
    return { path, text, bytes: info.size }
  }
  throw new Error(
    `fleet.createTask: brief 文件不存在："${raw}"（${candidates.length > 0 ? `已查找 ${candidates.join('、')}` : '没有可用的 workspace 根'}，可改用绝对路径）${ 
      lastError === '' ? '' : ` | ${lastError.slice(0, 120)}`}`
  )
}

/** 候选根 + 相对路径的拼接：根尾分隔符与相对头分隔符都归一，统一用 `/`（fs 在 Windows 上同样接受）。 */
function joinRoot(root, rel) {
  const base = String(root ?? '')
    .trim()
    .replace(/[\\/]+$/, '')
  if (base === '') {return rel}
  return `${base}/${rel.replace(/^[\\/]+/, '')}`
}

/**
 * 按幂等键找已存在的任务（F-103 去重判定点）：store 契约没有「按 key 读」的方法，
 * 所以按项目扫 listTasks（rows 带 idempotencyKey）；store 侧的 UNIQUE 索引只兜并发竞态，
 * 不能替本层记账（否则「audit 记一次去重」只能从键命中反推）。
 * @param {{ listTasks?: (filter: object) => Promise<Array<{ idempotencyKey?: string|null }>> }} store
 * @param {string} projectId @param {string} key @returns {Promise<{ id: string }|null>}
 */
async function findTaskByKey(store, projectId, key) {
  if (typeof store.listTasks !== 'function') {return null}
  let rows = []
  try {
    rows = (await store.listTasks({ projectId })) ?? []
  } catch {
    return null
  }
  for (const row of rows) {
    if (row?.idempotencyKey === key) {return row}
  }
  return null
}

/**
 * 创建 fleet.createTask / fleet.action 处理器。
 * @param {Object} deps
 * @param {import('../../shared/fleet-store-contract.mjs').FleetStoreContract} deps.store store 契约实现
 * @param {{ snapshot: () => Promise<unknown>, emit: () => Promise<unknown>,
 *   clearSeen?: (taskId: string) => void }} deps.observer observer（快照来源 + 推送通道 + unseen 标记）
 * @param {import('./orca-host.mjs').FleetOrcaHost} deps.host host 桥（inject/answer 的 terminal.sendText）
 * @param {() => Promise<string|null|undefined>} [deps.githubTokenProvider] GitHub token 运行时注入点
 *   （PR 通道用）。宿主侧目前没有 secrets/settings 读取 API（见 orca-host.mjs 的 host call 面），
 *   因此由 main 会话接线：实现里直接读宿主提供的凭据来源（如环境/宿主后续新增的 secrets host call），
 *   返回 string（缺失/不可用时返回 null）；token 永不落盘、永不进 DB、永不进 git config。
 * @param {{ fetch?: typeof fetch, execFile?: (file: string, args: string[], options?: object)
 *   => Promise<{ stdout: string, stderr: string }>, directGit?: { isEnabled: () => Promise<boolean>,
 *   refusal: (action: string) => string } }} [deps.prDeps] PR 模块依赖注入点
 *   （测试 mock；生产留空用 pr.mjs 的默认实现）。`directGit` 同时是 approve 侧的闸门读点——
 *   `pr.skipped` 的 `gate_closed` 与 pr.mjs 的拒绝必须来自同一个策略对象，否则两层会各说各话。
 * @param {{ cancel?: (task: unknown) => Promise<void> }} [deps.runner] RunnerPort（
 *   worker/host/orca-runner.mjs 的 createOrcaRunner 返回值）。pause 动作用它终止在跑的 agent
 *   进程（F-204：runner.cancel = 时间线 paneKey → terminal.close）。缺省时 pause 退化为直接
 *   调 host.terminal.close（同一个 host 桥、同一份 paneKey 规则），两者都没有就记
 *   audit 'task.cancel_skipped'——状态迁移照常成功，动作绝不因止血通道缺失而失败。
 * @param {{ unlink: Function }} [deps.fs] D27a：删除派发提示词文件用的 fs（默认
 *   node:fs/promises；单测注入以断言删除/模拟删除失败）。与 scheduler 的 fs 端口同一形状。
 * @param {{ salvage: (input: { worktreePath?: string|null, taskId?: string }) => Promise<{ committed: boolean,
 *   dirty?: { total?: number, staged?: number, unstaged?: number, untracked?: number }, files?: string[],
 *   commit?: string|null, subject?: string }>, inspect?: Function }|null} [deps.salvager]
 *   D46：抢救器（worker/host/worktree-salvage.mjs 的 createWorktreeSalvager 返回值）。add/commit 是
 *   第 5 个 worker 直连 git 点，闸门 `allowLocalDirectGit` 由它在**任何路径校验之前**判；缺省 null
 *   时 salvage 报「通道未接线」（与 runner/PR 通道一样，缺注入项绝不能退化成静默成功或自己 spawn git）。
 * @param {{ branchTemplate?: string }} [deps.hookConfig] D73：分支模板配置，**与 main.mjs 交给
 *   createFleetHookHandlers 的 config 同一份**（同一个 `resolveFleetHookConfig` 解析口径）。
 *   只在 `tasks.branch` 缺失、需要回退推导 head 分支时用到；缺省即 DEFAULT_BRANCH_TEMPLATE。
 * @returns {{ createTask: (input: unknown) => Promise<{ taskId: string }>,
 *   action: (input: unknown) => Promise<{ ok: boolean }> }}
 */
export function createTaskActions({
  store,
  observer,
  host,
  githubTokenProvider,
  prDeps = {},
  runner = null,
  fs = null,
  salvager = null,
  hookConfig = null
}) {
  if (
    !store ||
    typeof store.createTask !== 'function' ||
    typeof store.getTask !== 'function' ||
    typeof store.transitionTask !== 'function' ||
    typeof store.listEvents !== 'function'
  ) {
    throw new TypeError(
      'createTaskActions 需要 store（至少 createTask/getTask/transitionTask/listEvents，见 fleet-store-contract.mjs）'
    )
  }
  if (!observer || typeof observer.emit !== 'function' || typeof observer.snapshot !== 'function') {
    throw new TypeError('createTaskActions 需要 observer（emit 推送 + snapshot 读项目集合）')
  }
  if (!host || typeof host.terminal?.sendText !== 'function') {
    throw new TypeError(
      'createTaskActions 需要 host（createOrcaHost 的返回值，inject/answer 用 terminal.sendText）'
    )
  }

  /** 动作成功后立即推一帧全量快照；推送失败（限速/桥错）不影响动作结果。 */
  const pushSnapshot = async () => {
    try {
      await observer.emit()
    } catch {
      // observer 内部已审计 post 错误；这里吞掉，动作结果照常返回。
    }
  }

  // D27a：提示词文件删除用的 fs 端口（缺省 node:fs/promises；单测注入以断言删除/模拟失败）。
  const fsDeps = fs ?? nodeFsPromises

  /** observer 快照的项目行（id/name），createTask 一次取回、既校验 projectId 又供 issue 键用。 */
  const snapshotProjects = async () => {
    const snap = await observer.snapshot()
    return Array.isArray(snap?.projects) ? snap.projects : []
  }

  // ── PR 通道（WP3.4 fork+PR）：wait_review→done 的伴生动作 ────────────────────

  /** createPullRequest 处理器（fetch/execFile 由 prDeps 注入，生产用 pr.mjs 默认实现，测试可 mock）。 */
  const createPr = createPullRequest(prDeps)
  /** 直连 git 闸门：与 pr.mjs 用同一个策略对象（prDeps.directGit 已在构造期校验过形状）。 */
  const prGate = prDeps?.directGit ?? defaultDirectGitPolicy
  /** D45：生效映射 = KV 运行期覆盖 ∪ 源码默认（approve 与 issue 幂等键都走这里，不再看字面量）。 */
  const prMap = createPrMapStore({ store })

  /** PR 未建成时的伴生记录（intervention + audit），失败吞掉不打断 approve（同 recordSideEffects 口径）。 */
  const recordPrOutcome = async (taskId, projectId, outcome, reason, extra = {}) => {
    await recordSideEffects(
      store,
      taskId,
      'pr',
      { outcome, reason, ...extra },
      outcome === 'created' ? 'pr.created' : outcome === 'skipped' ? 'pr.skipped' : 'pr.failed',
      { taskId, projectId, reason, ...extra }
    )
  }

  /**
   * fork+PR 映射的查键候选（按优先级）：任务 projectId（小写）→ observer 快照里该项目的
   * name（小写）。真机 projectId 是宿主 UUID，映射按人类可读键登记，只查 id 会永远 miss。
   * @param {unknown} rawProjectId @param {Array<{ id?: string, name?: string }>} projects
   * @returns {string[]}
   */
  const prMapKeysFrom = (rawProjectId, projects) => {
    const raw = typeof rawProjectId === 'string' ? rawProjectId.trim() : ''
    const keys = raw === '' ? [] : [raw.toLowerCase()]
    if (raw === '') {return keys}
    for (const project of projects) {
      if (project?.id === raw && typeof project.name === 'string' && project.name.trim() !== '') {
        keys.push(project.name.trim().toLowerCase())
      }
    }
    return keys
  }

  /** 快照的项目集合；读失败按空集合处理（prMapKeysOf 的既有口径：映射查不到只是少一条回落键）。 */
  const snapshotProjectsQuietly = async () => {
    try {
      return await snapshotProjects()
    } catch {
      return []
    }
  }

  /**
   * 项目的 fork+PR 查键候选（projectId → 快照项目名），供 approve 的 PR 通道用。
   * @param {{ projectId?: string }} task
   * @returns {Promise<string[]>}
   */
  const prMapKeysOf = async (task) => prMapKeysFrom(task.projectId, await snapshotProjectsQuietly())

  /**
   * issue 幂等键的 repo 位：项目命中生效映射（D45：运行期 ∪ 默认）时给 upstream（`owner/repo`，
   * PRD F-103 的「同一 issue」身份），没命中时退 projectId（小写）——同一项目里的同一个 issue
   * 仍然只建一个任务。
   * @param {string} projectId @param {Array<{ id?: string, name?: string }>} projects @returns {Promise<string>}
   */
  const issueRepoOf = async (projectId, projects) => {
    const { entry } = await prMap.resolve(prMapKeysFrom(projectId, projects))
    if (entry?.upstream) {return entry.upstream}
    return String(projectId ?? '').toLowerCase()
  }

  /**
   * brief 相对路径的候选根（F-101）：本项目在宿主里的 workspace 路径（worktree / folder 都算，
   * 去重、封顶 BRIEF_ROOT_MAX）打底 worker cwd。列不出来就只剩 cwd——readBriefFile 的错误文案会把
   * 查找过的根逐个点名，用户改用绝对路径即可。
   * @param {string} projectId @returns {Promise<string[]>}
   */
  const briefRootsOf = async (projectId) => {
    const roots = []
    try {
      const rows = (await host.workspace?.list?.({}))?.workspaces ?? []
      for (const row of rows) {
        if (row?.projectId !== projectId) {continue}
        const path = typeof row.path === 'string' ? row.path.trim() : ''
        if (path === '' || roots.includes(path)) {continue}
        roots.push(path)
        if (roots.length >= BRIEF_ROOT_MAX - 1) {break}
      }
    } catch {
      // 宿主探测失败不该打断创建：回落到 cwd。
    }
    roots.push(process.cwd())
    return roots
  }
  /**
   * 该项目能不能用 worktree 派发（F-102 的创建期校验）。判据保守：`workspace.list` 里属于该项目的行
   * 只要有一行不是 `kind:'folder'` 就放行；全是 folder 才判死。列不出来（宿主失败、或该项目压根没有行）
   * 一律放行——探测不确定不是拒绝用户的理由。
   * WHY 要在创建期拦：folder 型项目建不出 worktree，宿主回
   * `workspace.create 失败 [action_failed]: folder projects have no worktrees`，任务只会在派发时变成
   * `launch_failed` 并计入熔断（真机 T-17）。
   * @param {string} projectId @returns {Promise<boolean>}
   */
  const projectAcceptsWorktree = async (projectId) => {
    try {
      const rows = (await host.workspace?.list?.({}))?.workspaces ?? []
      const mine = Array.isArray(rows) ? rows.filter((row) => row?.projectId === projectId) : []
      if (mine.length === 0) {return true}
      return mine.some((row) => row?.kind !== 'folder')
    } catch {
      return true
    }
  }

  /** 去重命中审计（F-103 验收的「audit 记一次去重」）；写失败不影响返回已有 taskId。 */
  const recordDedupe = async (taskId, detail) => {
    try {
      await store.appendAudit?.(DEDUPE_AUDIT_KIND, { taskId, ...detail })
    } catch {
      // 审计失败照常。
    }
  }

  /**
   * 评审通过（wait_review→done）后的 fork+PR 尝试：按 projectId 查**生效映射**（D45：KV 运行期
   * 覆盖 ∪ 源码默认）得 upstream/fork/base；head 分支取任务行的 branch（宿主权威值，D73），
   * 缺失才按模板回退推导。token 经 githubTokenProvider 运行时注入。本函数不抛错：任何失败
   * （闸门关闭 / 未知项目 / 缺 token / 缺 worktreePath / 缺 head 分支 / push 失败 / HTTP 错误）
   * 都只记 intervention + audit 并返回 prError——状态迁移已成功，不让 approve 回滚。
   *
   * 跳过时的五层判定按「先决条件」排序，并把层名写进 `detail.code`（见 PR_SKIP_CODES）：
   * 闸门关闭时不再报「缺 token」（那会把人往配 token 上带），映射不命中时也不再和 token 混成一条。
   * @param {import('../../shared/fleet-store-contract.mjs').TaskRow} task 迁移前的任务行
   *   （worktreePath 从任务记录读取；该字段由并行智能体落库）
   * @returns {Promise<{ ok: true, prUrl?: string, prNumber?: number, prError?: string }>}
   */
  const tryCreatePullRequest = async (task) => {
    let gateOpen = true
    try {
      gateOpen = await prGate.isEnabled()
    } catch {
      gateOpen = true // 与 direct-git-policy 同口径：读闸失败是宿主问题，不顺手关通道。
    }
    if (!gateOpen) {
      const reason = `${prGate.refusal('git push（fork+PR 通道的推送步骤）')}（fork+PR 因此跳过）`
      await recordPrOutcome(task.id, task.projectId, 'skipped', reason, {
        code: PR_SKIP_CODES.gateClosed
      })
      return { ok: true, prError: reason }
    }

    const { entry: mapped, source: mapSource } = await prMap.resolve(await prMapKeysOf(task))
    if (!mapped) {
      const view = await prMap.list()
      const supported = view.entries.map((entry) => entry.projectId).join('、')
      const reason =
        `项目 "${task.projectId}" 不在 fork+PR 映射里（支持 ${supported}），跳过 PR 创建${ 
        view.kvReadError ? '（运行期映射读取失败，本次只按源码默认匹配）' : ''}`
      await recordPrOutcome(task.id, task.projectId, 'skipped', reason, {
        code: PR_SKIP_CODES.noMapping,
        mapKeys: supported,
        mapRuntimeCount: view.runtimeCount,
        mapKvError: view.kvReadError
      })
      // D38：这条分支既没合主线也没 PR，只在审计流水里留一行不够——补一条时间线事件说明
      // 「等人工 merge」。真正建了 PR 的路径（head 去处是 PR）不落这条，两边不混。
      await recordMergePendingEvent(store, task)
      return { ok: true, prError: reason }
    }

    let token = null
    try {
      token = typeof githubTokenProvider === 'function' ? await githubTokenProvider() : null
    } catch {
      token = null // provider 抛错按 token 缺失处理，不让 approve 失败。
    }
    if (typeof token !== 'string' || token === '') {
      const reason = 'GitHub token 缺失（githubTokenProvider 未配置或返回空），跳过 PR 创建'
      await recordPrOutcome(task.id, task.projectId, 'skipped', reason, {
        code: PR_SKIP_CODES.noToken,
        mapSource
      })
      return { ok: true, prError: reason }
    }

    const worktreePath =
      typeof task.worktreePath === 'string' && task.worktreePath.trim() !== ''
        ? task.worktreePath
        : null
    if (worktreePath === null) {
      const reason =
        '任务记录缺少 worktreePath（worktree 绝对路径尚未落库），无法 push head 分支，跳过 PR 创建'
      await recordPrOutcome(task.id, task.projectId, 'skipped', reason, {
        code: PR_SKIP_CODES.noWorktree,
        mapSource
      })
      return { ok: true, prError: reason }
    }

    // D73：head 分支取宿主落在 tasks.branch 的权威值（宿主重名时会自己加 `-N` 后缀，模板推不出），
    // 缺失才按模板回退推导；两者都没有就说明任务没建起来，跳过而不是编一个假分支名。
    const { headBranch, source: headBranchSource } = resolvePrHeadBranch(task, hookConfig)
    if (headBranch === null) {
      const reason =
        '任务行既没有宿主返回的 branch，也无法按分支模板推导 head（任务未建起 worktree/分支），跳过 PR 创建'
      await recordPrOutcome(task.id, task.projectId, 'skipped', reason, {
        code: PR_SKIP_CODES.noHeadBranch,
        mapSource
      })
      return { ok: true, prError: reason }
    }
    const title = clampPrTitle(task.title)
    const body = buildPrBody({
      taskTitle: task.title,
      prompt: task.prompt,
      issueNumber: parseIssueRef(task.title),
      headBranch,
      baseBranch: mapped.base
    })
    try {
      const { prUrl, prNumber } = await createPr({
        token,
        upstreamRepo: mapped.upstream,
        forkRepo: mapped.fork,
        headBranch,
        baseBranch: mapped.base,
        title,
        body,
        worktreePath
      })
      // setTaskReview 由并行智能体按固定签名 setTaskReview(taskId, patch:{ prUrl? }) 落地；
      // 当前 store 缺该方法（旧桩）或落库失败都不回滚 approve——PR 已建成是事实，记 audit 说明。
      if (typeof store.setTaskReview === 'function') {
        try {
          await store.setTaskReview(task.id, { prUrl })
        } catch (cause) {
          const reason = `PR #${prNumber} 已创建但 setTaskReview 落库失败: ${
            cause instanceof Error ? cause.message : String(cause)
          }`
          await recordPrOutcome(task.id, task.projectId, 'failed', reason, {
            prUrl,
            prNumber,
            code: 'review_write_failed',
            mapSource
          })
          return { ok: true, prUrl, prNumber, prError: reason }
        }
      }
      await recordPrOutcome(task.id, task.projectId, 'created', 'PR 已创建', {
        prUrl,
        prNumber,
        head: headBranch,
        // D73：head 是宿主权威值还是回退推导值，落库可辨（回退时评审人要知道这条不是宿主给的名）。
        headBranchSource,
        base: mapped.base,
        // D45：映射来自运行期还是源码默认，事后能在库里直接读出来。
        code: 'created',
        mapSource
      })
      return { ok: true, prUrl, prNumber }
    } catch (cause) {
      // pr.mjs 的错误消息已脱敏（不含 token）；这里再兜底一次防止任何路径漏出。
      const reason = redactToken(token, cause instanceof Error ? cause.message : String(cause))
      await recordPrOutcome(task.id, task.projectId, 'failed', reason, {
        code: 'create_failed',
        head: headBranch,
        headBranchSource,
        mapSource
      })
      return { ok: true, prError: reason }
    }
  }

  // ── fleet.createTask ──────────────────────────────────────────────────────

  /**
   * 拆单入参校验（F-106）：dependsOn / parentTaskId 的形状与引用存在性在这里就报清楚，
   * 让 frame 拿到「哪个 id 不存在」这种可直接改的错误；自引用与环由 store 在同一事务里
   * 兜底（新任务的 id 要到落库时才知道，这一层判不了）。
   * 返回 undefined = 本次没给出该字段（不写 key，交给 store 默认）。
   * @param {unknown} value
   * @param {'dependsOn'|'parentTaskId'} field
   * @returns {Promise<string[]|string|undefined>}
   */
  async function resolveSplitRefs(value, field) {
    if (value === undefined || value === null) {return undefined}
    if (field === 'parentTaskId') {
      if (typeof value !== 'string' || value.trim() === '') {
        throw new Error(
          'fleet.createTask: parentTaskId 必须是非空字符串（父任务的展示 id，如 T-12）'
        )
      }
      if (!(await store.getTask(value))) {
        throw new Error(
          `fleet.createTask: parentTaskId "${value}" 对应的任务不存在，先建父任务再拆子任务`
        )
      }
      return value
    }
    if (!Array.isArray(value)) {
      throw new Error('fleet.createTask: dependsOn 必须是任务 id 字符串数组（如 ["T-12"]）')
    }
    for (const id of value) {
      if (typeof id !== 'string' || id.trim() === '') {
        throw new Error(`fleet.createTask: dependsOn 每一项必须是非空字符串（收到 ${String(id)}）`)
      }
    }
    const ids = normalizeDependsOn(value)
    const missing = []
    for (const id of ids) {
      if (await store.getTask(id)) {continue}
      if (!missing.includes(id)) {missing.push(id)}
    }
    if (missing.length > 0) {
      throw new Error(`fleet.createTask: dependsOn 引用的任务不存在：${missing.join('、')}`)
    }
    return ids
  }

  /**
   * 依赖边落一条时间线事件（kind='dependency'，text 形如「依赖 T-1、T-3」）。两个用处：
   * - 看板：observer 的 TaskView 目前不带 dependsOn（投影字段扩展见交付报告），前端可以从
   *   这条事件的 text 里抠出 T-<n> 出徽标；why 决策链（F-602）也顺带能追溯到依赖是哪来的。
   * - 幂等：同 idempotencyKey 复用已有任务时（F-103 零副作用），时间线里已有同样的依赖事件就跳过。
   * 事件通道失败不影响创建（同 recordSideEffects 口径）。
   * @param {string} taskId @param {string[]} ids
   */
  async function recordDependencyEvent(taskId, ids) {
    const text = `依赖 ${ids.join('、')}`
    try {
      const events = await store.listEvents?.(taskId)
      const already = (events ?? []).some(
        (event) =>
          event.kind === 'dependency' && event.payload?.dependsOn?.join('、') === ids.join('、')
      )
      if (already) {return}
      await store.appendEvent?.(taskId, 'dependency', { text, dependsOn: ids })
    } catch {
      // 时间线只是展示通道，创建结果照常。
    }
  }

  /**
   * 创建任务：input 校验 → store.createTask（pending_approval）→ audit('task.created') → 推快照。
   * 入参键集以 `CREATE_TASK_PARAM_KEYS` 为单一事实（逐键类型/默认写在本函数体内），清单之外的键
   * 当场抛——见 `assertCreateTaskParamKeys`。
   * @param {unknown} input
   */
  async function createTask(input) {
    const params = typeof input === 'object' && input !== null ? input : {}
    // 闸门在任何副作用之前：不落库、不记审计、不派生幂等键（F-736）。
    assertCreateTaskParamKeys(params)

    const title = params.title
    if (typeof title !== 'string' || title.trim().length === 0 || title.length > 200) {
      throw new Error('fleet.createTask: title 必须是 1..200 字符的非空字符串')
    }
    const prompt = params.prompt
    if (typeof prompt !== 'string' || prompt.trim().length === 0) {
      throw new Error('fleet.createTask: prompt 必须是非空字符串')
    }
    const projectId = params.projectId
    if (typeof projectId !== 'string' || projectId === '') {
      throw new Error('fleet.createTask: projectId 必须是当前快照项目集合里的项目 id')
    }
    const projects = await snapshotProjects()
    const projectIds = new Set()
    for (const project of projects) {
      if (typeof project?.id === 'string' && project.id !== '') {projectIds.add(project.id)}
    }
    if (!projectIds.has(projectId)) {
      const known = [...projectIds].sort().join('、')
      throw new Error(
        `fleet.createTask: projectId "${projectId}" 不在当前快照的项目集合（${known === '' ? '空' : known}）里`
      )
    }
    // F-102 创建期入口校验：folder 型项目注定在派发时死掉，别把它塞进队列（真机 T-17 → launch_failed）。
    if (!(await projectAcceptsWorktree(projectId))) {
      throw new Error(
        `fleet.createTask: 项目 "${projectId}" 的工作区是 folder 型，fleet 建不出 worktree（宿主会回 "folder projects have no worktrees"）。请改用仓库型项目，或把该目录注册成仓库。`
      )
    }
    // D58：agentKind 闭集校验。位置是硬约束——必须在 prompt 必填校验之后（脏 prompt 先按 prompt 报错，
    // 调用方一次修一个字段），又必须早于 briefPath 读取、幂等键派生与 store.createTask（别让脏 agentKind
    // 进库或留下半条任务记录；建工作树更晚，发生在调度器派发时）。
    const agentKind =
      params.agentKind === undefined || params.agentKind === null || params.agentKind === ''
        ? DEFAULT_CREATE_AGENT_KIND
        : params.agentKind
    // 非字符串（对象/数字/数组）走同一扇门：includes 认不出它们，必须显式判类型。
    if (typeof agentKind !== 'string' || !CREATE_AGENT_KINDS.includes(agentKind)) {
      const echoed =
        typeof params.agentKind === 'string'
          ? JSON.stringify(params.agentKind.slice(0, 80))
          : params.agentKind === null || params.agentKind === undefined
            ? '缺省'
            : typeof params.agentKind
      throw Object.assign(
        new Error(
          `fleet.createTask: agentKind 必须是 ${CREATE_AGENT_KINDS.join(' | ')} 之一（默认 ${DEFAULT_CREATE_AGENT_KIND}），收到 ${echoed}。` +
            `脏 agentKind 一律不落库：它会被当成底座路由依据（qoder-cli = 无头底座 B，其余 = TUI 底座 A），` +
            `而派发期被宿主拒绝没有任何补救出口（D58/§44）。`
        ),
        { code: 'invalid_params' }
      )
    }
    /** @type {{ timeoutSec?: number }} */
    const extra = {}
    if (params.timeoutSec !== undefined && params.timeoutSec !== null) {
      if (
        typeof params.timeoutSec !== 'number' ||
        !Number.isFinite(params.timeoutSec) ||
        params.timeoutSec <= 0
      ) {
        throw new Error('fleet.createTask: timeoutSec 必须是正数（秒）')
      }
      extra.timeoutSec = Math.round(params.timeoutSec)
    }
    if (params.base !== undefined && params.base !== null) {
      if (typeof params.base !== 'string') {
        throw new Error('fleet.createTask: base 必须是字符串（省略该字段表示用项目默认基线）')
      }
      // 真机缺口：base 会经 F-305 钩子原样填进宿主 workspace.create 的起点 ref，必须在这层拦下
      // 路径穿越/选项注入（validateBaseRef 抛错发生在 store.createTask 之前，不留半条任务记录）。
      extra.base = validateBaseRef(params.base)
    }
    if (params.maxTurns !== undefined && params.maxTurns !== null) {
      if (
        typeof params.maxTurns !== 'number' ||
        !Number.isInteger(params.maxTurns) ||
        params.maxTurns <= 0
      ) {
        throw new Error('fleet.createTask: maxTurns 必须是正整数')
      }
      extra.maxTurns = params.maxTurns
    }
    if (params.budgetUsd !== undefined && params.budgetUsd !== null) {
      if (
        typeof params.budgetUsd !== 'number' ||
        !Number.isFinite(params.budgetUsd) ||
        params.budgetUsd <= 0
      ) {
        throw new Error('fleet.createTask: budgetUsd 必须是正数')
      }
      extra.budgetUsd = params.budgetUsd
    }
    // F-101 brief：文件内容在派发前就并进 prompt——调度器只搬运 TaskRow.prompt，没有第二次机会。
    const briefPathArg =
      typeof params.briefPath === 'string' && params.briefPath.trim() !== ''
        ? params.briefPath.trim()
        : params.briefPath
    const brief = await readBriefFile(briefPathArg, await briefRootsOf(projectId))
    // brief 正文逐字并进，不再补换行：文件自带行尾换行时多出来的空行会让 diff/复现看到幽灵尾行。
    const finalPrompt =
      brief === null ? prompt : `${prompt}\n\n--- brief: ${brief.path} ---\n${brief.text}`

    // F-103 幂等：调用方给的键原样透传；没给就按任务身份派生（issue 引用优先），让「同一件事
    // 重复派发」在 UI 重新打开弹层后仍然收敛。
    let keySource = 'explicit'
    let idempotencyKey
    if (params.idempotencyKey !== undefined && params.idempotencyKey !== null) {
      if (typeof params.idempotencyKey !== 'string' || params.idempotencyKey === '') {
        throw new Error('fleet.createTask: idempotencyKey 必须是非空字符串')
      }
      idempotencyKey = params.idempotencyKey
    } else {
      const derived = deriveIdempotencyKey({
        projectId,
        title,
        prompt,
        // 键用用户写下的路径字面量，不用解析后的绝对路径：workspace 根顺序变了也不换键。
        briefPath:
          briefPathArg === null || briefPathArg === undefined ? null : String(briefPathArg),
        repoId: await issueRepoOf(projectId, projects)
      })
      idempotencyKey = derived.key
      keySource = derived.source
    }
    // 拆单（F-106）：先校验引用再落库，错误消息要点名 id。
    const dependsOn = await resolveSplitRefs(params.dependsOn, 'dependsOn')
    const parentTaskId = await resolveSplitRefs(params.parentTaskId, 'parentTaskId')

    // 命中已有键（store 只有 UNIQUE 索引、没有按键查询的口子，见 findTaskByKey）：记一次去重审计、
    // 返回已有任务，绝不建第二个。
    const hit = await findTaskByKey(store, projectId, idempotencyKey)
    if (hit) {
      await recordDedupe(hit.id, { projectId: hit.projectId, idempotencyKey, keySource })
      await pushSnapshot()
      return { taskId: hit.id, deduped: true }
    }

    const row = await store.createTask({
      title,
      prompt: finalPrompt,
      projectId,
      agentKind,
      idempotencyKey,
      ...(dependsOn !== undefined ? { dependsOn } : {}),
      ...(parentTaskId !== undefined ? { parentTaskId } : {}),
      ...extra
    })
    // 并发竞态落在 store 侧 UNIQUE 命中：返回的是旧行（字段对不上），同样按去重记账、不记 task.created。
    if (row.prompt !== finalPrompt || row.title !== title || row.projectId !== projectId) {
      await recordDedupe(row.id, { projectId: row.projectId, idempotencyKey, keySource })
      await pushSnapshot()
      return { taskId: row.id, deduped: true }
    }
    // 拆单（F-106）：依赖信息带进审计；键不是调用方给的时候记明来源，去重才有得可查。
    try {
      await store.appendAudit?.('task.created', {
        taskId: row.id,
        projectId: row.projectId,
        agentKind: row.agentKind,
        timeoutSec: row.timeoutSec ?? null,
        idempotencyKey: row.idempotencyKey ?? null,
        ...(keySource === 'explicit' ? {} : { idempotencyKeySource: keySource }),
        ...(brief === null ? {} : { briefPath: brief.path, briefBytes: brief.bytes }),
        ...(dependsOn !== undefined ? { dependsOn } : {}),
        ...(parentTaskId !== undefined ? { parentTaskId } : {})
      })
    } catch {
      // 审计失败不影响创建结果。
    }
    if (Array.isArray(dependsOn) && dependsOn.length > 0) {
      await recordDependencyEvent(row.id, dependsOn)
    }
    await pushSnapshot()
    return { taskId: row.id }
  }

  // ── fleet.action ──────────────────────────────────────────────────────────

  /**
   * 时间线最近一条 'launched' 事件（调度器 dispatch 落库 { runId, paneKey }）。
   * @param {string} taskId
   */
  const lastLaunchedEvent = async (taskId) => {
    const events = await store.listEvents(taskId)
    return findLastLaunchedEvent(events)
  }

  /** inject/answer 的 payload.text 校验（host call terminal.sendText 契约 1..4096）。 */
  const requireActionText = (name, payload) => {
    const text = payload?.text
    if (typeof text !== 'string' || text.length === 0 || text.length > ACTION_TEXT_MAX) {
      throw new Error(
        `fleet.action ${name}: payload.text 必须是 1..${ACTION_TEXT_MAX} 字符的字符串`
      )
    }
    return text
  }

  async function approve(task, payload) {
    const note = noteOf(payload, 'fleet.action approve')
    const fromStatus = task.status
    // 双关：pending_approval 是「批准派发」，wait_review 是「评审通过」（editor 卡片「通过」）。
    if (fromStatus !== 'pending_approval' && fromStatus !== 'wait_review') {
      throw new Error(
        `fleet.action approve: 任务 ${task.id} 当前状态 ${fromStatus}，不能批准（仅 pending_approval→queued、wait_review→done）`
      )
    }
    const to = fromStatus === 'pending_approval' ? 'queued' : 'done'
    await store.transitionTask(task.id, to, {
      reason: to === 'queued' ? 'approved' : 'review_approved',
      actor: 'user',
      ...(note !== null ? { detail: { note } } : {})
    })
    // intervention/audit 是迁移的伴生记录，失败不影响动作结果（对齐 main.mjs 的 safeAudit 口径）。
    // 注意 fromStatus 先于 transition 捕获：内存 store 的 transitionTask 原地改行，之后读 task.status 已是新状态。
    await recordSideEffects(
      store,
      task.id,
      'approve',
      { note, from: fromStatus, to },
      'task.approved',
      {
        taskId: task.id,
        from: fromStatus,
        to,
        note
      }
    )
    // F-405：wait_review→done 是 worktree 可回收的第一个入口（pending_approval→queued 没有
    // worktree，recycleHint 自然为 null，无需分支排除）。放在 PR 通道前：PR 成败不影响提示。
    // D21：评审通过=终态，best-effort 关掉本任务全部已记录 fleet 终端（PR 通道不依赖终端）。
    if (to === 'done') {
      await recordRecycleHint(store, task)
      await closeTaskTerminalsBestEffort(task, 'approve')
      // D27a：done 是终态，best-effort 删掉本任务的派发提示词文件（失败不影响收口）。
      await closePromptFileBestEffort(task)
    }
    // 评审通过（wait_review→done）后尝试 fork+PR：伴生动作，失败只记 intervention/audit + prError，
    // 不影响已成功的迁移（返回结果带 prError / prUrl+prNumber 说明，见 tryCreatePullRequest）。
    const prOutcome = to === 'done' ? await tryCreatePullRequest(task) : null
    await pushSnapshot()
    return prOutcome ? { ok: true, ...prOutcome } : { ok: true }
  }

  async function reject(task, payload) {
    const fromStatus = task.status
    if (fromStatus !== 'pending_approval' && fromStatus !== 'wait_review') {
      throw new Error(
        `fleet.action reject: 任务 ${task.id} 当前状态 ${fromStatus}，不能驳回（仅 pending_approval/wait_review）`
      )
    }
    const note = noteOf(payload, 'fleet.action reject')
    await store.transitionTask(task.id, 'failed', {
      reason: fromStatus === 'pending_approval' ? 'rejected' : 'review_rejected',
      actor: 'user',
      detail: { note }
    })
    await recordSideEffects(
      store,
      task.id,
      'reject',
      { note, from: fromStatus, to: 'failed' },
      'task.rejected',
      {
        taskId: task.id,
        from: fromStatus,
        to: 'failed',
        note
      }
    )
    // F-405：驳回落 failed 同样给出回收提示（pending_approval 驳回无 worktree 时不落事件）。
    await recordRecycleHint(store, task)
    // D21：驳回落 failed=终态，best-effort 关掉本任务全部已记录 fleet 终端。
    await closeTaskTerminalsBestEffort(task, 'reject')
    // D27a：failed 是终态，best-effort 删掉本任务的派发提示词文件（失败不影响收口）。
    await closePromptFileBestEffort(task)
    await pushSnapshot()
    return { ok: true }
  }

  async function pause(task) {
    if (task.status !== 'running') {
      throw new Error(
        `fleet.action pause: 任务 ${task.id} 当前状态 ${task.status}，只有运行中（running）可以暂停`
      )
    }
    await store.transitionTask(task.id, 'paused', { reason: 'paused_by_user', actor: 'user' })
    await recordSideEffects(
      store,
      task.id,
      'pause',
      { from: 'running', to: 'paused' },
      'task.paused',
      {
        taskId: task.id
      }
    )
    // F-204 暂停止血：状态迁移已生效，再去关任务终端（终端里跑的 agent 进程随之终止）。
    // 与 PR 通道同哲学——止血失败绝不回滚 paused，只记 audit。
    await cancelTaskTerminal(task)
    await pushSnapshot()
    return { ok: true }
  }

  /**
   * 人工终止：允许 pending_approval/queued/running/paused/wait_review → failed。
   * 状态机没有 cancelled，终态复用 failed（reason 'cancelled_by_user'）；done 已完成、
   * failed 已有「带答复重跑」通道，两者都不许取消。已派发过（时间线有 launched 的 paneKey）
   * 时复用 cancelTaskTerminal 关任务终端止血——止血失败不回滚已生效的 failed，只记审计
   * （与 pause 同哲学）。不触发 PR、不合并、不删 worktree/分支：只落 F-405 回收提示，删除留给人工。
   * @param {import('../../shared/fleet-store-contract.mjs').TaskRow} task
   */
  async function cancelTask(task) {
    const fromStatus = task.status
    if (!CANCELLABLE_STATUSES.includes(fromStatus) || !canTransition(fromStatus, 'failed')) {
      throw new Error(
        `fleet.action cancel: 任务 ${task.id} 当前状态 ${fromStatus}，不能取消（仅 pending_approval/queued/running/paused/wait_review 可以取消；done 已完成，failed 请用带答复重跑）`
      )
    }
    await store.transitionTask(task.id, 'failed', {
      reason: 'cancelled_by_user',
      actor: 'user',
      detail: { from: fromStatus }
    })
    await recordSideEffects(
      store,
      task.id,
      'cancel',
      { from: fromStatus, to: 'failed' },
      'task.cancelled_by_user',
      { taskId: task.id, from: fromStatus, to: 'failed' }
    )
    // F-405：failed 是可回收终态之一；回收只是提示，删除留给人工。
    await recordRecycleHint(store, task)
    // 只有派发过（时间线有任一非空 paneKey）的任务才有终端可关；从未派发不发 skip 审计噪声。
    // 判据用「全部已记录 paneKey」而非仅最后一条：末条 paneKey 为空（脏数据）时也不能漏关更早的轮次。
    let hasRecordedTerminals = false
    try {
      hasRecordedTerminals = collectLaunchedPaneKeys(await store.listEvents(task.id)).length > 0
    } catch {
      hasRecordedTerminals = false
    }
    if (hasRecordedTerminals) {
      await cancelTaskTerminal(task, { interventionKind: 'cancel' })
    }
    // D27a：cancel 落 failed 是终态，best-effort 删掉本任务的派发提示词文件（失败不影响收口）。
    await closePromptFileBestEffort(task)
    await pushSnapshot()
    return { ok: true }
  }

  /**
   * 关闭一组已记录 paneKey 的底层实现（D21）。按能力降级（都关插件自己开的终端，绝不碰宿主
   * 补的裸主终端）：runner.closeTaskTerminals（一次关全部）> runner.cancel（旧：只关最后一条）>
   * host.terminal.close（旧：只关最后一条）。永不抛错——整批失败也回收成 failed 列表，调用方
   * 只记审计、不改任务状态。
   * @param {import('../../shared/fleet-store-contract.mjs').TaskRow} task
   * @param {string[]} paneKeys
   * @returns {Promise<{ closed: string[], failed: Array<{ paneKey: string, reason: string }>,
   *   channel: 'runner-batch'|'runner-cancel'|'host-close'|'none' }>}
   */
  async function closePaneKeysBestEffort(task, paneKeys) {
    const keys = Array.isArray(paneKeys) ? paneKeys : []
    if (keys.length === 0) {return { closed: [], failed: [], channel: 'none' }}
    const lastKey = keys.at(-1)
    if (runner !== null && typeof runner?.closeTaskTerminals === 'function') {
      try {
        const out = await runner.closeTaskTerminals(task, { paneKeys: keys })
        return {
          closed: Array.isArray(out?.closed) ? out.closed : [],
          failed: Array.isArray(out?.failed) ? out.failed : [],
          channel: 'runner-batch'
        }
      } catch (cause) {
        const reason = cause instanceof Error ? cause.message : String(cause)
        return {
          closed: [],
          failed: keys.map((paneKey) => ({ paneKey, reason })),
          channel: 'runner-batch'
        }
      }
    }
    if (runner !== null && typeof runner?.cancel === 'function') {
      try {
        await runner.cancel(task)
        return { closed: [lastKey], failed: [], channel: 'runner-cancel' }
      } catch (cause) {
        const reason = cause instanceof Error ? cause.message : String(cause)
        return { closed: [], failed: [{ paneKey: lastKey, reason }], channel: 'runner-cancel' }
      }
    }
    if (typeof host.terminal?.close === 'function') {
      const closed = []
      const failed = []
      for (const paneKey of keys) {
        try {
          await host.terminal.close({ terminalId: paneKey })
          closed.push(paneKey)
        } catch (cause) {
          failed.push({ paneKey, reason: cause instanceof Error ? cause.message : String(cause) })
        }
      }
      return { closed, failed, channel: 'host-close' }
    }
    return { closed: [], failed: [], channel: 'none' }
  }

  /**
   * D27a：best-effort 删除本任务的派发提示词文件（D22c 文件通道）。
   *
   * 调度器只在失败终态（dispatch_failed / timeout_final / launch_lost / launch_failed / agent
   * 报错落 failed）删文件；三条最常见的人工收口（approve→done、reject→failed、cancel→failed）
   * 根本不经过调度器，原先漏删，导致每个正常完工的任务在临时目录里留下完整任务说明与收尾指令的
   * 副本，且随任务数线性增长。这里把清理挂到这三处终态上。
   *
   * 路径与删除实现直接复用 orca-runner（fleetDispatchPromptPath / removeDispatchPromptFile），
   * 与调度器同一口径，避免两处各自拼路径而删不到。删除失败/文件不存在一律吞掉——状态迁移与已有
   * 的关终端、回收提示等伴生动作绝不因此中断。fs 端口可注入（单测据此断言删除调用与模拟抛错）。
   * @param {{ id: string }} task
   */
  const closePromptFileBestEffort = async (task) => {
    try {
      await removeDispatchPromptFile(fleetDispatchPromptPath(task.id), { fs: fsDeps })
    } catch {
      // removeDispatchPromptFile 内部已吞错；这里再兜一层，防止注入的 fs 端口非预期抛错。
    }
  }

  /**
   * 终态（approve→done、reject→failed）关掉任务**全部已记录** fleet 终端（D21），用新审计 kind
   * （task.terminals_closed / task.terminal_close_failed），与 pause/cancel 的旧 kind 区分。只记
   * 审计、绝不抛错、绝不改状态：迁移已生效，止血失败不回滚。
   * @param {import('../../shared/fleet-store-contract.mjs').TaskRow} task
   * @param {string} context 审计用的触发点（approve / reject）
   */
  async function closeTaskTerminalsBestEffort(task, context) {
    let paneKeys = []
    try {
      paneKeys = collectLaunchedPaneKeys(await store.listEvents(task.id))
    } catch {
      return // 时间线读不到：没有可确认的归属终端，宁可不动。
    }
    if (paneKeys.length === 0) {return}
    const outcome = await closePaneKeysBestEffort(task, paneKeys)
    if (outcome.channel === 'none') {return}
    const detail = {
      taskId: task.id,
      closed: outcome.closed.length,
      context,
      ...(outcome.closed.length > 0 ? { terminals: outcome.closed } : {}),
      ...(outcome.failed.length > 0 ? { failed: outcome.failed } : {})
    }
    try {
      if (outcome.closed.length > 0) {await store.appendAudit?.('task.terminals_closed', detail)}
    } catch {
      // 审计失败不回滚已成功的迁移。
    }
    try {
      if (outcome.failed.length > 0) {await store.appendAudit?.('task.terminal_close_failed', detail)}
    } catch {
      // 同上。
    }
  }

  /**
   * 关停任务的全部已记录 fleet 终端（pause/cancel 的伴生止血，F-204 × D21）。不抛错：
   * - 时间线没有任何 'launched' paneKey（任务没派发过）→ audit 'task.cancel_skipped'；
   * - 没有止血通道（runner/host 都没有关终端能力）→ 同上 skip；
   * - 任一终端关闭失败 → audit/干预 'task.cancel_failed'（带失败列表；成功数记进 closed）；
   * - 全部成功 → audit 'task.cancelled'（detail 补 closed 数量）。
   * 优先 runner.closeTaskTerminals（关全部），缺省退化为旧行为：runner.cancel / host.terminal.close
   * 只关最后一条 paneKey。既有 kind 的含义与「先迁移后止血」的先后顺序保持不变。
   * @param {import('../../shared/fleet-store-contract.mjs').TaskRow} task
   * @param {{ interventionKind?: string }} [opts] 止血失败时干预记录的 kind（pause 缺省；cancel 传 'cancel'）
   * @returns {Promise<{ cancelled: boolean }>}
   */
  async function cancelTaskTerminal(task, { interventionKind = 'pause' } = {}) {
    const auditSkip = async (reason) => {
      try {
        await store.appendAudit?.('task.cancel_skipped', { taskId: task.id, reason })
      } catch {
        // 审计失败不影响动作结果。
      }
      return { cancelled: false }
    }
    let paneKeys = []
    try {
      paneKeys = collectLaunchedPaneKeys(await store.listEvents(task.id))
    } catch {
      paneKeys = [] // 时间线读不到按「无终端记录」处理，不让止血探测失败带崩动作。
    }
    if (paneKeys.length === 0) {
      return auditSkip("任务时间线没有可用的终端记录（'launched' 事件的 paneKey），没有要停的进程")
    }
    const outcome = await closePaneKeysBestEffort(task, paneKeys)
    if (outcome.channel === 'none') {
      return auditSkip('止血通道不可用（既未注入 runner，host 桥也没有 terminal.close）')
    }
    if (outcome.failed.length > 0) {
      const { paneKey, reason } = outcome.failed[0]
      await recordSideEffects(
        store,
        task.id,
        interventionKind,
        {
          outcome: 'cancel_failed',
          terminalId: paneKey,
          reason,
          closed: outcome.closed.length,
          failed: outcome.failed
        },
        'task.cancel_failed',
        {
          taskId: task.id,
          terminalId: paneKey,
          reason,
          closed: outcome.closed.length,
          failed: outcome.failed
        }
      )
      return { cancelled: false }
    }
    try {
      await store.appendAudit?.('task.cancelled', {
        taskId: task.id,
        terminalId: paneKeys.at(-1),
        closed: outcome.closed.length,
        terminals: outcome.closed
      })
    } catch {
      // 记账失败不改变「终端已关」这个事实。
    }
    return { cancelled: true }
  }

  /**
   * 人工重试计入续跑次数（F-404 验收要能看出这是第几轮）。只在 failed 入口调：
   * resumed_count 同时是 F-301 自动续跑的预算（`resumedCount < autoResumeMax`，默认 1），
   * paused 的既有续跑不去吞掉这份预算（保持「paused 行为不变」）。
   * 迁移成功之后才计数——状态机拒绝时不该留下半次重试；计数通道挂了也不回滚已生效的入队。
   * @param {string} taskId
   * @returns {Promise<number|null>} 新计数（store 未实现该方法时 null）
   */
  const bumpResumedForHumanRetry = async (taskId) => {
    try {
      const next = await store.bumpResumedCount?.(taskId)
      return typeof next === 'number' ? next : null
    } catch {
      return null
    }
  }

  /**
   * 人工续跑（不带文本的纯重试）：paused→queued 与 failed→queued 两条入口。
   * F-404 后半——状态机（shared/fleet-core.mjs TASK_TRANSITIONS）一直留着 failed→queued 这条
   * 「唯一的失败复用通道」，但动作表面先于状态机把自己关在 paused 里，驳回后的任务只能重开单。
   * 两条入口都不碰终端：failed 的进程已退出，注入文本是骗人的成功；paused 的注入归 answer。
   * 熔断（F-306「连续失败后不再**自动**重试」）判定只在调度器，本入口不看任何连败状态，
   * 人工重试始终放行。
   * @param {import('../../shared/fleet-store-contract.mjs').TaskRow} task
   */
  async function resumeTask(task) {
    const fromStatus = task.status
    if (fromStatus !== 'paused' && fromStatus !== 'failed') {
      throw new Error(
        `fleet.action resume: 任务 ${task.id} 当前状态 ${fromStatus}，只有已暂停（paused）或失败（failed）可以续跑`
      )
    }
    // →queued 后 scheduler 下个 tick 重新 claim（reason 'resumed_by_user' 是调度器判定
    // 「复用同一 worktree 与会话」的依据，形状是跨模块契约，别改）。
    await store.transitionTask(task.id, 'queued', {
      reason: 'resumed_by_user',
      actor: 'user',
      detail: { from: fromStatus }
    })
    const resumedCount = fromStatus === 'failed' ? await bumpResumedForHumanRetry(task.id) : null
    await recordSideEffects(
      store,
      task.id,
      'resume',
      { from: fromStatus, to: 'queued' },
      'task.resumed',
      {
        taskId: task.id,
        from: fromStatus,
        to: 'queued',
        ...(resumedCount !== null ? { resumedCount } : {})
      }
    )
    await pushSnapshot()
    return { ok: true }
  }

  /**
   * inject / answer 共用入口。
   * - inject：只注入文本，无状态迁移，但**动手前先判「这一轮还在不在」**（F-731：轮次已结束就报错，
   *   见 turnEndedSignal）——过去的「任何状态都行」是假绿投递的来源。
   * - answer + paused：文本注入还活着的终端，再 paused→queued（reason 'answered'）。
   * - answer + failed：不注入——终端里的进程已退出，sendText 只会静默丢失（看板显示「已答复」
   *   而 agent 从没读到，比报错更坏）。答复随入队迁移落进 transition 的 detail.text，
   *   由调度器在续跑派发时作为新 prompt 交给 runner（复用同一 worktree 与会话，F-206）。
   *   因此 failed 分支也不需要 launched/paneKey：派发前就失败（launch_failed / 驳回）的任务
   *   从来没有终端记录，按旧路径会被「时间线没有可用的终端记录」误拒。
   * @param {import('../../shared/fleet-store-contract.mjs').TaskRow} task
   * @param {{ text?: unknown }} payload
   * @param {'inject'|'answer'} name
   */
  async function injectOrAnswer(task, payload, name) {
    const text = requireActionText(name, payload)
    if (name === 'answer' && task.status !== 'paused' && task.status !== 'failed') {
      throw new Error(
        `fleet.action answer: 任务 ${task.id} 当前状态 ${task.status}，只有已暂停（paused）或失败（failed）可以带答复续跑`
      )
    }
    if (name === 'answer' && task.status === 'failed') {
      await store.transitionTask(task.id, 'queued', {
        reason: 'resumed_by_user',
        actor: 'user',
        detail: { from: 'failed', text }
      })
      const resumedCount = await bumpResumedForHumanRetry(task.id)
      await recordSideEffects(
        store,
        task.id,
        name,
        { text, from: 'failed', to: 'queued' },
        'task.answered',
        {
          taskId: task.id,
          from: 'failed',
          to: 'queued',
          textLength: text.length,
          ...(resumedCount !== null ? { resumedCount } : {})
        }
      )
      await pushSnapshot()
      return { ok: true }
    }
    const launched = await lastLaunchedEvent(task.id)
    const paneKey = launched?.payload?.paneKey ?? null
    if (launched === null || typeof paneKey !== 'string' || paneKey === '') {
      throw new Error(
        `fleet.action ${name}: 任务 ${task.id} 时间线没有可用的终端记录（'launched' 事件的 paneKey，任务还没被派发过或派发未落库），无法${name === 'inject' ? '注入' : '答复'}`
      )
    }
    if (name === 'inject') {
      const roundRunId = typeof launched.runId === 'string' ? launched.runId : null
      const ended = turnEndedSignal(task, await store.listEvents(task.id), roundRunId)
      if (ended !== null) {
        throw new Error(
          `fleet.action inject: 任务 ${task.id} 这一轮已经结束（${ended}），` +
            `sendText 只会静默丢失（看板显示「已注入」而 agent 从没读到，比报错更坏），已拒绝发送。` +
            `正解：fleet.action reject（payload.note 写清要补的口径）→ fleet.action answer（payload.text 同一段话）——` +
            `answer 的 failed 分支不注入终端，文本随 transition 的 detail.text 由调度器在续跑派发时作为新 prompt 交给 runner（复用同一 worktree 与会话，F-206）`
        )
      }
    }
    await host.terminal.sendText({ terminalId: paneKey, text, enter: true })
    if (name === 'answer') {
      await store.transitionTask(task.id, 'queued', { reason: 'answered', actor: 'user' })
    }
    await recordSideEffects(
      store,
      task.id,
      name,
      {
        text,
        terminalId: paneKey,
        workspaceId: launched.payload?.runId ?? null,
        ...(name === 'answer' ? { from: 'paused', to: 'queued' } : {})
      },
      name === 'inject' ? 'task.injected' : 'task.answered',
      {
        taskId: task.id,
        terminalId: paneKey,
        textLength: text.length,
        ...(name === 'answer' ? { from: 'paused', to: 'queued' } : {})
      }
    )
    await pushSnapshot()
    return { ok: true }
  }

  /**
   * 聚焦终端（F-503）：视图动作，无状态迁移。终端定位复用 inject/answer 的机制——
   * 任务时间线最近一条 'launched' 事件的 paneKey（= orca terminalId）。
   * terminal.focus 是 host API ≥1.7 / capability workspace:write 的方法；窄接口（orca-host.mjs）
   * 若未包装（host.terminal.focus 缺失）给清晰错误（main.mjs 接线时会给 host 补适配方法）。
   * 宿主返回 focused=false（被更新的聚焦请求抢先 / 窗口无法显示）时记 audit 并抛错——
   * 动作要有可见结果（F-503 验收），静默成功会让用户以为聚焦了。
   * @param {import('../../shared/fleet-store-contract.mjs').TaskRow} task
   */
  async function focus(task) {
    if (task.status === 'pending_approval') {
      throw new Error(
        `fleet.action focus: 任务 ${task.id} 还没派发（pending_approval），没有可聚焦的终端`
      )
    }
    if (typeof host.terminal?.focus !== 'function') {
      throw new Error(
        'fleet.action focus: 宿主桥不支持 terminal.focus（需要 Orca host API ≥1.7 / capability workspace:write）'
      )
    }
    const launched = await lastLaunchedEvent(task.id)
    const paneKey = launched?.payload?.paneKey ?? null
    if (launched === null || typeof paneKey !== 'string' || paneKey === '') {
      throw new Error(
        `fleet.action focus: 任务 ${task.id} 时间线没有可用的终端记录（'launched' 事件的 paneKey，任务还没被派发过或派发未落库），无法聚焦`
      )
    }
    const result = await host.terminal.focus({ terminalId: paneKey })
    if (result?.focused === false) {
      await recordSideEffects(
        store,
        task.id,
        'focus',
        { outcome: 'not_focused', terminalId: paneKey },
        'task.focus_failed',
        { taskId: task.id, terminalId: paneKey }
      )
      throw new Error(
        `fleet.action focus: 终端 ${paneKey} 未能聚焦（被更新的聚焦请求抢先，或窗口无法显示该终端）`
      )
    }
    await recordSideEffects(
      store,
      task.id,
      'focus',
      { terminalId: paneKey, workspaceId: launched.payload?.runId ?? null },
      'task.focused',
      { taskId: task.id, terminalId: paneKey }
    )
    await pushSnapshot()
    return { ok: true }
  }

  async function markSeen(task) {
    // unseen 是 observer 快照层的内存 overlay（overlayByTask）：对齐它的机制直接清标记。
    if (typeof observer.clearSeen === 'function') {
      observer.clearSeen(task.id)
    }
    await pushSnapshot()
    return { ok: true }
  }

  /**
   * 一次抢救尝试的落账（D46）：一条时间线事件 + 一条干预 + 一条审计，三条通道都失败吞掉——
   * git 侧的结果已经发生，记账通道挂了不能把动作结果改写（同 recordSideEffects 口径）。
   *
   * 事件 kind='salvage'，text 自带结论（commit 数/SHA/为什么没抢成）：observer 投影层只把
   * payload.text 搬进 TaskEventView（其余键丢在投影处），所以只写在 payload 字段上的事实到不了看板。
   * 干净与失败同样落事件——「点了、没抢出东西」本身就是要留痕的判定，否则重试的审核人无从知道
   * 上一次是空转还是压根没跑。一次尝试恰好一条事件（不按 dirty 与否分叉）。
   * @param {import('../../shared/fleet-store-contract.mjs').TaskRow} task
   * @param {{ outcome: 'committed'|'clean'|'failed', text: string, auditKind: string,
   *   code?: string|null, commit?: string|null, dirty?: object|null, files?: string[],
   *   fromStatus: string }} info
   */
  const recordSalvageAttempt = async (task, info) => {
    const branch =
      typeof task.branch === 'string' && task.branch.trim() !== '' ? task.branch.trim() : null
    const worktreePath =
      typeof task.worktreePath === 'string' && task.worktreePath.trim() !== ''
        ? task.worktreePath.trim()
        : null
    const files = Array.isArray(info.files) ? info.files : []
    const dirtyTotal = Number.isFinite(info.dirty?.total) ? info.dirty.total : null
    const detail = {
      taskId: task.id,
      outcome: info.outcome,
      fromStatus: info.fromStatus,
      ...(info.code ? { code: info.code } : {}),
      ...(info.commit ? { commit: info.commit } : {}),
      ...(dirtyTotal !== null ? { dirtyFiles: dirtyTotal } : {}),
      // D48：dirtyFiles 是下界还是实数，必须能从这条记录本身分辨（截断只可能来自 -uall 的护栏）。
      ...(info.dirty?.truncated === true ? { dirtyTruncated: true } : {}),
      ...(files.length > 0 ? { files } : {}),
      ...(branch === null ? {} : { branch }),
      ...(worktreePath === null ? {} : { worktreePath })
    }
    try {
      await store.appendEvent?.(task.id, SALVAGE_EVENT_KIND, { ...detail, text: info.text })
    } catch {
      // 时间线只是展示通道。
    }
    await recordSideEffects(
      store,
      task.id,
      'salvage',
      { ...detail, text: info.text },
      info.auditKind,
      detail
    )
  }

  /**
   * D46 抢救：在任务**自己的**工作树里把未提交改动 add + commit 到该任务**自己的**分支上。
   * 语义与边界见文件头 D46 段（路径只取 `tasks.worktree_path`、只 add/commit、守
   * `allowLocalDirectGit` 闸门、幂等、失败不回滚状态机）。git 侧的全部判定在注入的 salvager 里，
   * 本函数只做「状态门 → 调用 → 落账 → 推快照」，并且**从不 transitionTask**。
   * @param {import('../../shared/fleet-store-contract.mjs').TaskRow} task
   */
  async function salvage(task) {
    const fromStatus = task.status
    if (!SALVAGE_STATUSES.includes(fromStatus)) {
      throw new Error(
        fromStatus === 'done'
          ? `fleet.action salvage: 任务 ${task.id} 已 done——人工是按放行当时的分支内容通过的，此时再落一笔提交会让「已通过的内容」发生变化，看板与合并都会读乱。确实漏了改动请重开一条任务，或人工在该工作树里提交（判定与取证见审计 §39）`
          : `fleet.action salvage: 任务 ${task.id} 当前状态 ${fromStatus}，不能抢救（仅 ${SALVAGE_STATUSES.join('/')} 这些不再写工作树的状态开放；running/paused 的 agent 还在写同一棵树，抢它是竞态；pending_approval/queued 还没派发，没有工作树）`
      )
    }
    if (salvager === null || typeof salvager.salvage !== 'function') {
      throw new Error(
        'fleet.action salvage: 抢救通道未接线（createTaskActions 没有收到 salvager，见 worker/host/worktree-salvage.mjs）'
      )
    }
    // 路径只从任务记录来。worktreePath 缺失/空串由 salvager 统一判（它会给 missing_worktree 码），
    // 本层不猜、不回退到 branch 名或 workspace.list——「猜一个目录然后往里面写」是这条动作最坏的失败模式。
    const worktreePath = typeof task.worktreePath === 'string' ? task.worktreePath : ''
    let result
    try {
      result = await salvager.salvage({ worktreePath, taskId: task.id })
    } catch (cause) {
      const code = typeof cause?.salvageCode === 'string' ? cause.salvageCode : 'salvage_failed'
      // SalvageError 的文案本身已带「抢救失败：」，别再叠一层（事件文本要能直接读）。
      const reason = cause instanceof Error ? cause.message : String(cause)
      const text = reason.startsWith('抢救失败') ? reason : `抢救失败：${reason}`
      await recordSalvageAttempt(task, {
        outcome: 'failed',
        text,
        auditKind: 'task.salvage_failed',
        code,
        fromStatus
      })
      await pushSnapshot()
      throw new Error(
        `fleet.action salvage: ${cause instanceof Error ? cause.message : String(cause)}`
      )
    }
    const dirty = result?.dirty ?? null
    const dirtyTotal = Number.isFinite(dirty?.total) ? dirty.total : 0
    const files = Array.isArray(result?.files) ? result.files : []
    const branch =
      typeof task.branch === 'string' && task.branch.trim() !== '' ? task.branch.trim() : null
    if (result?.committed !== true) {
      // 幂等出口：树是干净的，什么都没写。第二次点仍然走这里，不会有两笔空 commit。
      const text = `工作树没有未提交改动，无可抢救改动（未产生提交），任务状态保持 ${fromStatus}`
      await recordSalvageAttempt(task, {
        outcome: 'clean',
        text,
        auditKind: 'task.salvage_clean',
        dirty,
        fromStatus
      })
      await pushSnapshot()
      return {
        ok: true,
        salvage: {
          committed: false,
          reason: 'nothing_to_salvage',
          dirtyFiles: dirtyTotal,
          message: '无可抢救改动'
        }
      }
    }
    const commit = typeof result.commit === 'string' && result.commit !== '' ? result.commit : null
    // D48：截断时把「至少」写进事件正文——text 是唯一穿过投影层到达看板的通道，只加 payload
    // 字段等于没加。数量口径与实现层的 dirty.truncated 同源，本层不再自己数文件。
    const dirtyLabel =
      dirty?.truncated === true
        ? `至少 ${dirtyTotal} 项（计数截断于 ${Number.isFinite(dirty.truncatedAt) ? dirty.truncatedAt : dirtyTotal}）`
        : `${dirtyTotal} 项`
    const text =
      `已抢救 ${dirtyLabel}未提交改动 → ${commit ? `commit ${commit}` : '一笔提交（HEAD 短 SHA 未取到）'}` +
      ` 落在 ${branch ?? '该任务当前检出的分支'}；未 push、未删工作树，任务状态保持 ${fromStatus}`
    await recordSalvageAttempt(task, {
      outcome: 'committed',
      text,
      auditKind: 'task.salvaged',
      commit,
      dirty,
      files,
      fromStatus
    })
    await pushSnapshot()
    return {
      ok: true,
      salvage: {
        committed: true,
        commit,
        dirtyFiles: dirtyTotal,
        ...(dirty?.truncated === true ? { dirtyTruncated: true } : {}),
        files,
        branch,
        subject: typeof result.subject === 'string' ? result.subject : null
      }
    }
  }

  /**
   * 人工动作入口：{ action, taskId, payload? }（payload 约定见 shared/fleet-protocol.mjs）。
   * D49：入参键名走闭集校验（见 assertKnownActionKeys）——未知顶层键与未知 payload 键都拒绝执行，
   * 因为「返回 ok:true 而评审理由静默消失」比报错坏得多（真机 EV 5229）。校验排在读库之前。
   * @param {unknown} input
   */
  async function action(input) {
    const params = typeof input === 'object' && input !== null ? input : {}
    const name = params.action
    if (typeof name !== 'string' || !KNOWN_ACTIONS.includes(name)) {
      throw new Error(
        `fleet.action: 未知动作 ${JSON.stringify(name ?? null)}（支持 ${KNOWN_ACTIONS.join('|')}）`
      )
    }
    const payload = assertKnownActionKeys(name, params)
    const taskId = params.taskId
    if (typeof taskId !== 'string' || taskId === '') {
      throw new Error(`fleet.action ${name}: taskId 必须是非空字符串`)
    }
    const task = await store.getTask(taskId)
    if (!task) {
      throw new Error(`fleet.action ${name}: 任务 ${taskId} 不存在`)
    }
    switch (name) {
      case 'approve':
        return approve(task, payload)
      case 'reject':
        return reject(task, payload)
      case 'pause':
        return pause(task)
      case 'cancel':
        return cancelTask(task)
      case 'resume':
        return resumeTask(task)
      case 'inject':
        return injectOrAnswer(task, payload, 'inject')
      case 'answer':
        return injectOrAnswer(task, payload, 'answer')
      case 'focus':
        return focus(task)
      case 'markSeen':
        return markSeen(task)
      case 'salvage':
        return salvage(task)
      default:
        // KNOWN_ACTIONS 已收口，理论不可达。
        throw new Error(`fleet.action: 未知动作 ${String(name)}`)
    }
  }

  return { createTask, action }
}
