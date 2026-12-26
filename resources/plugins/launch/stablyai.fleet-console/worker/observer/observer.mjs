/**
 * Observer：把「store 任务行 + orca 宿主轮询（agents.list / workspace.list）+ 外部喂入的
 * agent 状态事件」合成 FleetSnapshot（shared/fleet-protocol.mjs 的 TaskView/FleetSnapshot），
 * 经注入的 post(payload) 推给 panels（EVENTS.state）。
 *
 * 契约要点：
 * - TaskView 字段与 lane 一律按 shared/fleet-protocol.mjs / fleet-core.mjs：lane = laneForStatus(status)；
 *   observer 只做投影，不改 store 状态机（状态迁移是 scheduler 的职责）。
 * - TaskView.paneKey（聚焦终端用，F-503）取任务时间线最近 'launched' 事件的 paneKey（只读投影）；
 *   worker 未派发时为 null，编辑器须容忍缺省。
 * - TaskView.dependsOn（F-106 拆单依赖）只投影 store 行的 depends_on 列（经 normalizeDependsOn 归一），
 *   不解析时间线事件文本；行上没这一列（老库/替身）时字段整体缺省，见 taskDependsOn。
 * - TaskView.parentTaskId（F-701 拆单血缘）同口径只投影 store 行的 parent_task_id 列，不解析事件文本；
 *   有列无父 → null，没这一列 → 字段整体缺省（「确认无父」与「无从得知」不互相冒充），见 taskParentTaskId。
 * - TaskEventView.runId（F-707 按轮次展开决策链）同口径只投影 store 行的 runId 列（驼峰——两套 store 的
 *   listEvents 出口都把库列 run_id 改成了名 runId）；有列无轮 → null，没这一列 → 字段整体缺省，见 eventRunId。
 * - TaskEventView.sessionId（S5b 补 F-707 剩下那一半：会话锚点）**只**从 kind='launched' 行的
 *   payload.sessionId 投影，且过调度器同一道 D84 闸门（payload.sessionLost === true 一律落 null，
 *   不 import 调度器，判据同源由 observer.test.mjs 钉住）；别的 kind 就算 payload 带 sessionId 也不投影
 *   （调度侧只认 launched），行上没 payload 对象 / payload 没这个键 → 字段整体缺省，见 eventSessionId。
 * - TaskEventView.sessionLost（S5d 把「锚点失效」从 sessionId 的 null 里拆出来）只取**同一条 launched
 *   行** payload 上的 sessionLost 键，三态与 D84 判据都跟 sessionId 同一套（非 launched → 字段整体
 *   缺省，**不**写 false 冒充「确认没失效」），见 eventSessionLost。投影出 null 的原因由此可分：
 *   sessionLost===true 是 D84 判失效，否则是无头首轮天生拿不到；仍是只读投影，不新增请求面。
 * - FleetSnapshot.revision 每次 emit 自增（限速丢弃的快照也计版本，保证单调）。
 * - 宿主权限类失败（consent_required / capability_denied / not_permitted，见 HOST_DENIAL_CODES）额外
 *   投影为 FleetSnapshot.hostIssue（可选字段）：轮询的吞错语义一字不动（照旧审计 + 用 store 数据发帧），
 *   只是让展示面有机会把「插件被宿主拒了」变成人工可见的告警。事故粘住到下一轮全绿轮询才清。
 * - post 前 256KiB 裁剪：超限先丢弃全部非活动任务（ACTIVE_STATUSES 之外）并标记
 *   `truncated: true`（协议可选字段，纯增量）；仍超限再按 updatedAt 倒序逐个丢尾巴，
 *   单条任务自身超限时尽力而为（桥会拒收 >256KiB）。
 * - FleetSnapshot.hostSessions（F-724 第 1 轮，只读）：本机 `agent.listSessions` 里 running 且
 *   sessionId 不在「已纳管集合」（本项目全部 launched 过 D84 的锚点，与 TaskEventView.sessionId
 *   同一口径）的会话。三态同 hostIssue / starvation / eventDup 的先例：**存在** = 读到了
 *   （`items: []` 是「确实没有」）、**整体缺省** = 没读到（无能力 / 读失败 / 还没轮询过），
 *   读失败另写一条 observer.host_sessions_unavailable 审计，绝不虚报空数组。不进 tasks、
 *   不参与投影、不占并发名额，协议面仍是 16 请求 + 1 事件。
 * - 限速：默认 200 条 / 10s（orca 桥的同款限制，plugin-panel-bridge-protocol.ts:19-24）。
 *   超限丢弃并计数（dropped），置 needsResend；下一轮轮询发出的是全量快照，成功送达即视为补发完成。
 * - store 只走 shared/fleet-store-contract.mjs 的方法（listTasks/listEvents/getUsage/countActive/
 *   appendAudit）加只读扩展 listSlotOccupancy（占槽明细，D8 起用；D66 起 active 也走它）；
 *   测试可注入内存 fake，不 import worker/store 实现。
 *
 * 轮询的宿主数据用法（M0）：
 * - `workspace.list { includeStatus: true }`（1.7+；被拒则降级为不带参）→ workspace 索引：
 *   projects 快照取 union(workspace.projectId, 任务.projectId)，active 是占槽数（D66：与调度
 *   门限同口径，走 listSlotOccupancy / SLOT_STATUSES，queued 不计），含 queued 的活跃总数
 *   另记 activeIncludingQueued（store.countActive），limit 用注入配置
 *   （默认 3，设计稿 §1.4「每项目上限 3 名主智能体」）。
 * - `agents.list()`（焦点 workspace，1.2+）→ agent 普查缓存到 stats/审计；D14 起再按 running 任务
 *   解析出的 workspace 追加 `agents.list { workspaceId }`（1.10+），用于跨 worktree 对账：舰队任务的
 *   pane 都在各自任务的 worktree workspace 里，只看焦点 workspace 永远匹配不到。逐 workspace 查询
 *   失败（consent_required / 未知 id / 旧宿主不认参数）只跳过该 workspace，无参调用仍兜底。
 * - `agent.listSessions { limit }`（F-724，1.9+ / history:read）→ 每轮读一次，只投影成快照字段
 *   hostSessions（判重与截断见 worker/observer/host-sessions.mjs）：不建单、不派发、不参与对账。
 */

import {
  ACTIVE_STATUSES,
  laneForStatus,
  normalizeDependsOn,
  SLOT_STATUSES
} from '../../shared/fleet-core.mjs'
import {
  CHANGE_SUMMARY_POLL_LIMIT,
  createChangeSummaryArchiver,
  createCommitSubjects
} from '../host/change-summary.mjs'
import { lastLaunchedEvent } from '../host/launch-anchor.mjs'
// D8 快照可见性复用调度器的纯函数，保证快照与 queue_starved 审计同一口径。
// 该函数已抽到 scheduler/starvation.mjs（D12）：observer 的入口模块图不得静态依赖
// fleet-scheduler.mjs，否则 scheduler 模块缺失会让整个 worker 在导入阶段就崩。
import { computeStarvation } from '../scheduler/starvation.mjs'
// D11：用 agents.list 对账 running 任务，兜住丢失的 agent.status.changed（纯函数，无副作用）。
// D14：解析任务所在 workspace，按 workspace 查 agents.list（非焦点 workspace 的 pane 才查得到）。
import { reconcileAgentDone, resolveAgentTaskWorkspaceId } from './agent-reconcile.mjs'
// D17：轮询观察到的 non-done 状态与事件路径同口径喂收口 latch（集合口径单一来源）。
import { NON_DONE_AGENT_STATES } from './done-latch.mjs'
// F-724 第 1 轮：本机会话 → hostSessions 的纯投影（判重集合由本文件按 eventSessionId 口径算好传入）。
import {
  HOST_SESSIONS_SCAN_LIMIT,
  hostSessionRowsOf,
  unmanagedSessionsOf
} from './host-sessions.mjs'

/** worker → frame 单条 post 上限（plugin-panel-bridge-protocol.ts:19-24）。 */
const POST_BYTE_LIMIT = 256 * 1024
/** 桥限速：200 posts / 10s（plugin-panel-bridge-protocol.ts:19-24）。 */
const RATE_WINDOW_MS = 10_000
const RATE_MAX_POSTS = 200
/** 轮询间隔默认 10s（设计 §3.5「每 5–10s workspace.list 校正一次」）。 */
const DEFAULT_POLL_INTERVAL_MS = 10_000
/** lastEvent 文本摘要上限。 */
const LAST_EVENT_TEXT_MAX = 200
/** TaskView.events 单条 text 上限（shared/fleet-protocol.mjs TaskEventView）。 */
export const EVENT_VIEW_TEXT_MAX = 512
/** TaskView.events 条数上限（新→旧）。 */
export const EVENT_VIEW_MAX = 20
/** 默认全局并发上限（与 DEFAULT_SCHEDULER_CONFIG.globalLimit 一致；FleetSnapshot.globalCap）。 */
const DEFAULT_GLOBAL_CAP = 8
/** diffStat 计算失败（null）的缓存时长：期间不重复 spawn git，过后自动重试。 */
const DEFAULT_DIFF_FAILURE_TTL_MS = 60_000

/**
 * 来源词闭集——与 worker/store/fleet-store.mjs 的 EVENT_SOURCES 同一集合（那边是 appendEvent 的
 * opts.source 校验，这里是投影侧的挡刀）。**来源不是 kind**：D65 的根因就是 main 把 kind 写成
 * 'agent'（一个来源词），observer 照抄成 `agent: …` 前缀，拼出一个显示层拆不出标签的串。
 * 不 import store 模块（observer 的入口模块图刻意不依赖 worker/store），所以本地声明、注释指回来源。
 */
const EVENT_SOURCE_WORDS = Object.freeze(['scheduler', 'host', 'user', 'agent'])

/**
 * 宿主 agent 观测注记的摘要 kind（不落 events 表，只作 lastEvent 前缀）。
 * 声明式：board.tsx 的 EVENT_KIND_LABELS 里有 `agent_state: '宿主终端'`，splitEventLine 拆得出来——
 * 这是 D65「前缀必须是显示层认识的真 kind」的落点。新增此类 kind 必须两边同时登记。
 */
const AGENT_NOTE_KIND = 'agent_state'

/**
 * # 宿主门禁类失败（F-5xx D5 可见性）
 *
 * 宿主错误码全集是开放集合，但**权限类**只有三个（orca 源码逐条核实，没有 `plugin_disabled`
 * 这种码——禁用/未批/指纹过期都被折叠进 `consent_required`）：
 * - `src/shared/plugins/capabilities/plugin-capability-gate.ts:21-25`：
 *   `PluginGateErrorCode = unknown_method | capability_denied | consent_required | not_permitted`；
 * - 同文件 :56-64：`grantedCapabilities === null`（注释明说覆盖 unknown / disabled /
 *   **stale consent** 三种）→ `consent_required` + `plugin is not enabled with current consent`
 *   （真机 au 612 的原文）；:65-70：capability 缺失 → `capability_denied` +
 *   `plugin does not have the "<kind>" capability`；:44-55：proposed / surface 不匹配 → `not_permitted`；
 * - `src/main/plugins/workers/host-api/plugin-host-call-scope.ts:47-49`：调用中途被撤销 →
 *   `consent_required` + `plugin is no longer enabled`。
 *
 * 这三个码意味着「插件对宿主的所有调用都（或即将）被拒」：看板数据、观察者投影、派发全废，
 * 但轮询本身按既有语义继续吞错（不改容错策略）。所以把它们投影成快照的可选字段 `hostIssue`，
 * 让展示面（status-bar / notifications，二者每帧都收到同一 payload）能把它变成人工可见的信号。
 * 字段是纯增量（同 `truncated` / `globalCap` 的先例），编辑器不认识它时忽略即可。
 */
export const HOST_DENIAL_CODES = Object.freeze([
  'consent_required',
  'capability_denied',
  'not_permitted'
])

/** hostIssue.message 上限（宿主原文可能很长，快照要留给任务数组）。 */
export const HOST_ISSUE_MESSAGE_MAX = 240

/**
 * 从宿主错误里取「权限类」错误码：`OrcaHostCallError.code`（worker/host/orca-host.mjs 透传宿主
 * code）优先；其次从包装消息 `host call "x" 失败 [consent_required]: …` 里抠 `[code]`；最后退回
 * 宿主原文关键字（老宿主/别的包装层可能没有 code）。取不到 → null（非权限类失败）。
 * @param {unknown} error
 * @returns {string|null}
 */
export function hostDenialCodeOf(error) {
  const direct = typeof error?.code === 'string' ? error.code : ''
  if (HOST_DENIAL_CODES.includes(direct)) {return direct}
  const message =
    error instanceof Error ? error.message : typeof error === 'string' ? error : String(error ?? '')
  const bracket = /\[([a-z_]+)\]/.exec(message)
  if (bracket && HOST_DENIAL_CODES.includes(bracket[1])) {return bracket[1]}
  if (
    message.includes('consent_required') ||
    message.includes('plugin is not enabled') ||
    message.includes('plugin is no longer enabled')
  ) {
    return 'consent_required'
  }
  if (
    message.includes('capability_denied') ||
    /does not have the "[^"]+" capability/.test(message)
  ) {
    return 'capability_denied'
  }
  if (message.includes('not_permitted')) {return 'not_permitted'}
  return null
}

/**
 * 宿主失败 → 快照字段 `hostIssue`（非权限类失败返回 null，保持「只审计」的旧行为）。
 * @param {unknown} error
 * @param {string} since ISO 时间（本轮轮询的时钟，供展示面去重键与「中断多久」计算）
 * @returns {{ code: string, message: string, since: string }|null}
 */
export function hostIssueOf(error, since) {
  const code = hostDenialCodeOf(error)
  if (code === null) {return null}
  const message =
    error instanceof Error ? error.message : typeof error === 'string' ? error : String(error ?? '')
  return { code, message: message.slice(0, HOST_ISSUE_MESSAGE_MAX), since }
}

/**
 * D14：`agents.list { workspaceId }` 是否被宿主版本拒绝（参数本身不存在），而非该 workspace 不可用。
 * 旧宿主（<1.10）对多出来的 `workspaceId` 回 `invalid_params`；未知 id 映射为 `action_failed`
 * （"no workspace has this id"），不应混为一谈——前者一旦确认就永久退回无参调用。
 * @param {unknown} error
 * @returns {boolean}
 */
function workspaceIdParamUnsupported(error) {
  const code = typeof error?.code === 'string' ? error.code : ''
  if (code === 'invalid_params' || code === 'unknown_method') {return true}
  const message =
    error instanceof Error ? error.message : typeof error === 'string' ? error : String(error ?? '')
  return /\b(invalid_params|unknown_method)\b/.test(message)
}

/**
 * ── 宿主环境泄露行（D65）────────────────────────────────────────────────────────
 * 适配器从宿主终端抓来的原始行里，有一类既没有任务信息量、又泄露宿主环境：cmd 的提权提示符
 * （真机 T-116 的 `管理员：C:\Windows\System32\`）、盘符路径行、`...>` 提示符、user@host 提示符。
 *
 * **过滤是安全要求，不只是美观要求**：看板会长时间挂在屏幕上（甚至被截图进验收档案），
 * 宿主的用户名、目录层级、是否提权都不该经摘要进入 lastEvent / 事件流文本。
 *
 * 判据逐条命名、逐条有真机样本测试（见 observer.test.mjs 的 D65/D71 段）。一律要求「整行就是它」
 * 或「以它开头」，不做子串抹除——正文中段提到的路径属于人话的一部分（「改完 src/main/foo.ts」），
 * 按子串删会把摘要删成乱码。
 *
 * D71 把「盘符路径」那条从**前缀匹配**收紧成**独占整行**：T-117 那版只要一行以「标签: 盘符路径」开头
 * 就整行判丢，于是 `note: C:/Users/Admin/x 目录已清理` 这种完全合法的人工注记在看板上无声消失
 * （卡片侧 humanPhrase 直接空串，连「这里被过滤了」的痕迹都不留）。路径后面还跟着正文就说明那是
 * 人在说话，按人话保留；当时把「不吞人话」与「不漏路径」当成二选一，选了前者。
 *
 * D77 补上被漏掉的第三条路：**遮**。两条判据分工如下，缺一即错——
 * - 「盘符路径独占整行」：整行就是一条路径时**丢掉整行**（提示符回显、纯路径行，这种行没有正文可留）。
 *   它要求行内无空格，所以 `C:\Program Files\X` 落不到这条上。
 * - `HOST_ENV_PATH_TOKENS`「行内盘符路径片段」：路径只是行内一个片段时**只遮路径、留正文**，
 *   认带空格的绝对路径（真机最常见的 `C:\Program Files\…`、`C:\Users\…\AppData\…`）。
 * 后者绝不允许把整行判丢（那是 D71 刚拆掉的坑），前者绝不允许放宽到行内（那是 D71 的成因）。
 *
 * 与 editor/board.tsx 的 HOST_ENV_NOISE 是**刻意的双份实现**：editor frame 不能 import worker 模块
 * （见 board.tsx 文件头的模块解析约束），shared/ 契约文件不改，所以两道各自独立——worker 这第一道
 * 负责不把泄露写进快照，显示层那第二道负责不信任任何来源的文本。改判据必须两边一起改。
 */
export const HOST_ENV_NOISE = Object.freeze([
  // 真机 T-116：提权 cmd 的窗口标题「管理员：C:\Windows\System32\」被当成任务进展；
  // 英文版同族是「管理员: 命令提示符 - C:\Windows\System32」。标签后面必须带路径才算提示符行，
  // 免得把「管理员：请把权限调一下」这种人话误杀。
  {
    name: '提权标签 + 路径',
    re: /^(?:管理员|Administrator|命令提示符|Windows PowerShell)\s*[：:].*(?:[A-Za-z]:[\\/]|\\\\)/
  },
  // D71：盘符路径**独占整行**才算泄露（可带 label 前缀、尾随分隔符/空白），见上面文件内注释。
  // 裸路径行 C:\Users\x\y、D:/project/x 照挡；「D:/project/x 里改完了」是人话，不挡。
  { name: '盘符路径独占整行', re: /^(?:[^\s:：]{1,32}[：:]\s*)?[A-Za-z]:[\\/][^\s]*[/\\]?\s*$/ },
  // cmd / PowerShell 提示符：C:\Windows\System32>、PS C:\Users\Admin>
  { name: '盘符提示符（以 > 收尾）', re: /^[^\n]*[A-Za-z]:[\\/][^\n]*>\s*$/ },
  // bash / zsh 提示符：user@host:~/dir$、root@host:/tmp#
  { name: 'user@host 提示符', re: /^[A-Za-z0-9._$-]+@[A-Za-z0-9._-]+[:\s][^\n]*[$#>]\s*$/ },
  // POSIX 绝对路径独占整行（≥2 段，不吃单个 `/` 或一个词）。
  { name: 'POSIX 路径独占整行', re: /^\/(?:[A-Za-z0-9._~-]+\/?){2,}$/ },
  // UNC 共享路径独占整行。
  { name: 'UNC 路径独占整行', re: /^\\\\[A-Za-z0-9._$-]+(?:\\[^\s]*)+\\?$/ },
  // 只剩提示符符元的空行（`$`、`>`、`]}`）。
  { name: '裸提示符符元', re: /^[$#>%\]}\s]+$/ },
  // 唯一不看「整行」形态的一条：凭据一旦成串，行内其余内容都不值得为它冒挂出来的风险。
  // 收紧路径判据后有更多行进看板，这条是配套闸口——宁可挡错一行散文，也不许把明文令牌
  // 画上会长期挂在屏幕上、还会被截图进验收档案的看板（真机形态：ghp_/gho_/ghu_/ghs_/ghr_ + 36 位、
  // github_pat_11…、`Authorization: Bearer …`、`?token=` 查询串）。
  {
    name: '凭据形态',
    re: /(?:\bgh[pousr]_[A-Za-z0-9]{16,}\b|\bgithub_pat_[A-Za-z0-9_]{16,}|\bBearer\s+[A-Za-z0-9._~+/=-]{10,}|[?&]token=[^\s"'&]+)/i
  }
])

/**
 * D77：行内**盘符路径片段**的遮蔽判据（与 HOST_ENV_NOISE 严格分开：这张表永不参与整行判定，
 * 命中只把片段换成占位，同行正文照留）。判据形状 = `[盘符]:` + 分隔符 + 若干「段 + 分隔符」+ 末段：
 * - 前置断言把 `https:` 这类 URL scheme、`12:` 这类数字冒号挡在门外（盘符必须是单个字母，
 *   且前面不能再接字母/数字/`:`/`.`/`/`/`-`）；
 * - 段内允许空格，但**只有后面还能接分隔符时才允许**——于是 `C:\Program Files\nodejs\node.exe 跑的`
 *   遮到 `node.exe` 为止，「 跑的」留在行上；`装在 C:\Program Files 下面` 只遮 `C:\Program`，
 *   宁可可视部分剩一个 ` Files` 尾巴，也不多吃后面那半句像正文的东西，是刻意偏保守的取舍；
 * - 段内字符排除空白、分隔符、Windows 非法字符（`:*?"<>|`）与行尾常见标点
 *   （`,;，。；、！？：（）` 和引号/反引号/裸括号），免得把紧跟路径的那半句话一起抹掉。
 * 带 `g` 是替换用的，禁止拿去 `.test()`（global 正则有 lastIndex 状态）。
 */
export const HOST_ENV_PATH_TOKENS = Object.freeze([
  {
    name: '行内盘符路径片段',
    re: /(?<![A-Za-z0-9:./\\-])[A-Za-z]:[\\/]+(?:(?:[^\s\\/:*?"'<>|(),;，。；、！？：（）`]|\([^()\s]*\))+(?: +(?:[^\s\\/:*?"'<>|(),;，。；、！？：（）`]|\([^()\s]*\))+)*[\\/]+)*(?:[^\s\\/:*?"'<>|(),;，。；、！？：（）`]|\([^()\s]*\))*/g
  }
])

/** 行内遮蔽的占位：两侧必须是同一个串（board.test.tsx 逐字对拍），让读者看得见「这里被遮了」。 */
export const HOST_ENV_PATH_REDACTION = '（路径已隐藏）'

/** 抹掉一行里的宿主绝对盘符路径片段；非路径正文一字不动（D77）。 */
export function maskHostEnvPaths(line) {
  let masked = line
  for (const token of HOST_ENV_PATH_TOKENS) {
    masked = masked.replace(token.re, HOST_ENV_PATH_REDACTION)
  }
  return masked
}

/** 整行是否是宿主环境泄露。 */
export function isHostEnvNoiseLine(line) {
  const trimmed = typeof line === 'string' ? line.trim() : ''
  return trimmed !== '' && HOST_ENV_NOISE.some((criterion) => criterion.re.test(trimmed))
}

/** 逐行剔掉宿主环境泄露；全被剔掉返回空串（调用方按「没有可显示的正文」处理）。
 *  留下的行再过一遍 D77 的行内遮蔽——D71 之后 worker 侧不再「只剔不补」：整行剔除仍归
 *  显示层的 HOST_ENV_REDACTION，但行内片段没有别的通道能遮，两侧只能在同一处用同一个占位，
 *  否则 observer 与 editor 的判定就无法逐字等价（board.test.tsx 按样本对拍钉住这条）。 */
export function stripHostEnvNoise(text) {
  if (typeof text !== 'string') {return ''}
  return text
    .split('\n')
    .filter((line) => !isHostEnvNoiseLine(line))
    .map(maskHostEnvPaths)
    .join('\n')
    .trim()
}

/**
 * 单条时间线事件的人读文本（TaskEventView.text；无可用文本为空串）。
 * 摘要口径与 summarizeEvent（lastEvent）一致：payload.text → payload.reason；
 * transition 退化为 `from → to`，agent 事件退化为 `agent <state>`，launched 退化为
 * worktree 名 · 分支（runner 回查落库后的 'launched' payload）。kind 不拼进 text——
 * TaskEventView 有独立的 kind 字段，编辑器按 kind 配标签。
 * D65：两条摘要通道（这里与 summarizeEvent）的正文都先过 stripHostEnvNoise——宿主提示符/纯路径行
 * 不进快照；抽屉是明细面也照样过滤，泄露属安全边界，不因面放宽。
 * 放 observer（投影层）而不是 store：store 只存原始 payload，人读摘要是快照展示职责，
 * store 反向依赖展示逻辑会倒置分层（本文件的分层约定见文件头）。
 * @param {{ kind: string, payload: object|null, at: string }} event
 * @returns {string} ≤512 字符
 */
export function eventViewText(event) {
  const payload = (event != null && typeof event === 'object' ? event.payload : null) ?? {}
  const raw =
    (typeof payload.text === 'string' && payload.text) ||
    (typeof payload.reason === 'string' && payload.reason) ||
    (typeof payload.from === 'string' &&
    typeof payload.to === 'string' &&
    payload.from !== '' &&
    payload.to !== ''
      ? `${payload.from} → ${payload.to}`
      : '') ||
    (typeof payload.state === 'string' && payload.state !== '' ? `agent ${payload.state}` : '') ||
    (typeof payload.worktreeName === 'string' || typeof payload.branch === 'string'
      ? [payload.worktreeName, payload.branch]
          .filter((v) => typeof v === 'string' && v !== '')
          .join(' · ')
      : '')
  if (typeof raw !== 'string' || raw === '') {return ''}
  // D65：宿主终端来的 payload.text 可能是提示符/纯路径行，属宿主环境泄露，进时间线前先按行剔掉。
  return stripHostEnvNoise(raw).slice(0, EVENT_VIEW_TEXT_MAX)
}

/**
 * D83 读取侧去重：同内容的重复行折叠成一条，**保留最后一次出现**（时间线旧→新，所以留的是最新那条，
 * `events.slice(-20)` 截的就是真事件而不是同一段输出的第 N 份拷贝）。
 *
 * WHY 投影层做而不是只修写入侧：写入侧的 dedup_key 只能保证「以后不再产生」，**存量 659 行**
 * 按硬性边界不许删改（破坏性操作需用户拍板）。评审看到的必须是真账，所以读的时候也要收口。
 * 键 = `kind` + payload 的稳定序列化（与 store 落库的 JSON 同序：payload 是从那份 JSON 解析来的）。
 * 纯函数，不动入参；给 null/非数组回空表。
 * @param {Array<{ kind?: string, payload?: unknown }>|null|undefined} events 旧→新
 * @returns {Array<{ kind?: string, payload?: unknown }>} 旧→新，无同内容重复
 */
export function dedupeEventRows(events) {
  const list = Array.isArray(events) ? events : []
  const lastIndex = new Map()
  for (let i = 0; i < list.length; i += 1) {lastIndex.set(eventRowKeyOf(list[i]), i)}
  return list.filter((event, i) => lastIndex.get(eventRowKeyOf(event)) === i)
}

/** @param {{ kind?: string, payload?: unknown }|null|undefined} event @returns {string} */
function eventRowKeyOf(event) {
  const payload = event?.payload
  const body =
    typeof payload === 'string' ? payload : (JSON.stringify(payload ?? null) ?? String(payload))
  return `${event?.kind ?? ''}|${body}`
}

/**
 * 宿主 agent 观测注记的摘要（D65 前缀语义的另一半，overlay note 通道）。
 *
 * main 转发过来的 `kind` 恒为 `'agent'`（worker/main.mjs 的 toFleetAgentEvent），那是**来源词**、
 * 不是事件 kind，events 表里也没有这个 kind；直接当 kind 拼前缀就得到真机 T-116 的
 * `agent: 管理员：C:\Windows\System32\`。这里把来源词挡掉、前缀统一成声明式 kind
 * `agent_state`（board.tsx 的 EVENT_KIND_LABELS 有它，splitEventLine 拆得出来）；
 * 调用方真给了非来源词的 kind 才沿用。
 * 正文（宿主终端标题，真机样本就是提权提示符）先过 stripHostEnvNoise：被剔光时只剩裸 kind，
 * 卡片侧按 D64 隐去，抽屉侧显示「宿主终端」。
 * @param {{ kind?: string, text?: string, state?: string }|null|undefined} event
 * @returns {string}
 */
export function summarizeAgentNote(event) {
  const rawKind = typeof event?.kind === 'string' ? event.kind.trim() : ''
  const kind = rawKind !== '' && !EVENT_SOURCE_WORDS.includes(rawKind) ? rawKind : AGENT_NOTE_KIND
  const text = stripHostEnvNoise(typeof event?.text === 'string' ? event.text : '')
  if (text !== '') {return `${kind}: ${text.slice(0, LAST_EVENT_TEXT_MAX)}`}
  const state = stripHostEnvNoise(typeof event?.state === 'string' ? event.state : '')
  return state === '' ? kind : `${kind}: ${state.slice(0, LAST_EVENT_TEXT_MAX)}`
}

/**
 * TaskView.dependsOn（F-106 拆单依赖）：来源是 store 行的 depends_on 列（契约 TaskRow.dependsOn，
 * sqlite store 的 mapTask 已把列解析成数组；裸行/老替身可能给 depends_on 原文），**不**去解析时间线
 * 事件文本。归一走 shared/fleet-core.mjs 的 normalizeDependsOn：任务 id 字符串数组、去重、丢空串/空白、
 * 保持首次出现顺序；JSON 文本解析失败按「无依赖」处理，读路径一律不抛错。
 * 行上根本没有这一列（老库 / 替身没带）时返回 undefined —— 视图里字段整体缺省，不编造数据
 * （看板的 dependencyIdsOf 对缺省字段会退回时间线 dependency 事件文本，行为与本改动前一致）。
 * @param {TaskRow & { depends_on?: unknown }} row
 * @returns {string[]|undefined} 归一后的上游任务 id 数组；无该列时 undefined
 */
export function taskDependsOn(row) {
  const raw = row?.dependsOn !== undefined ? row.dependsOn : row?.depends_on
  if (raw === undefined) {return undefined}
  if (typeof raw === 'string') {
    try {
      return normalizeDependsOn(JSON.parse(raw))
    } catch {
      return []
    }
  }
  return normalizeDependsOn(raw)
}

/**
 * TaskView.parentTaskId（F-701 / F-106 血缘）：来源是 store 行的 parent_task_id 列。两套 store 实现
 * 已同口径把它投影成 TaskRow.parentTaskId（sqlite `mapTask` 的 `row.parent_task_id ?? null`、
 * 内存替身 `createTask` 的同名字段），裸行/老替身可能只带 snake_case 原文，故两种命名都认。
 * 空串按「无父任务」归一成 null（与 store 写入口径一致，也让消费侧不必再判一次空串）。
 * 行上根本没有这一列（老库 / 替身没带）时返回 undefined —— 视图里字段整体缺省，**不**写 null 冒充
 * 「确认没有父任务」：S2 的跨项目树要把「没有父」和「这一列不知道」摆成两种节点。
 * @param {TaskRow & { parent_task_id?: unknown }} row
 * @returns {string|null|undefined} 父任务展示 id；无父为 null；无该列时 undefined
 */
export function taskParentTaskId(row) {
  const raw = row?.parentTaskId !== undefined ? row.parentTaskId : row?.parent_task_id
  if (raw === undefined) {return undefined}
  return typeof raw === 'string' && raw !== '' ? raw : null
}

/**
 * TaskEventView.runId（F-707 按轮次展开决策链）：来源是 store 事件行的 run 归属列，三态口径与
 * taskParentTaskId 完全同一套（有值 → 字符串；列在但为空/非字符串 → null =「确认这条不属任何一轮」；
 * 行上根本没有这一列 → undefined =「无从得知」）。
 *
 * **只认驼峰 `event.runId`，不认 `run_id`**：库列名是 run_id，但两套 store 都在出口改名——
 * sqlite `worker/store/fleet-store.mjs` 的 listEvents 结尾 `runId: r.run_id ?? null`，
 * 内存替身 appendEvent 直接写 `runId`。读 snake_case 会永远拿到 undefined，于是三态整体退化成
 * 「字段缺省」、板面永远不出轮次分组，而测试照绿（没人断言到）。命名由 observer.test.mjs 的
 * 钉字段名用例守住。
 *
 * 与 parentTaskId 不同，「字段缺省」在生产里几乎不可达（sqlite 永远带该列，run_id 由迁移补齐），
 * 只属于老替身快照；仍按同一套三态实现，别让「读不到列」冒充「确认无轮次」。
 * @param {{ runId?: unknown }|null|undefined} event store 事件行（listEvents 契约口径）
 * @returns {string|null|undefined} 轮次 id；无轮次为 null；无该列时 undefined
 */
export function eventRunId(event) {
  const raw = event?.runId
  if (raw === undefined) {return undefined}
  // S5c 真机取证：生产库 128 条 change_summary 行的 run_id 列装着工作区身份（`identity:wt2:local:<uuid>`），
  // 不是派发回合 UUID。写侧已修（T-154 `d06765ef`），但历史脏数据仍在。读侧过滤：`identity:` 前缀
  // 一律当 null（「这一条不属于任何一轮」），不进轮次分组。
  if (typeof raw === 'string' && raw.startsWith('identity:')) {return null}
  return typeof raw === 'string' && raw !== '' ? raw : null
}

/**
 * TaskEventView.sessionId（S5b 补 F-707 的会话锚点）：**只**认 kind='launched' 的 payload.sessionId，
 * 三态口径与 eventRunId / taskParentTaskId 同一套（有值 → 字符串；键在但拿不到可用锚点 → null =
 * 「确认这一条没有可用锚点」；行上没 payload 对象 / payload 没这个键 → undefined =「无从得知」）。
 *
 * null 走的是调度侧同一道 **D84 闸门**（worker/scheduler/fleet-scheduler.mjs:324-332 的
 * planResumeDispatch，续跑认领真正读锚点的地方）：被标 `sessionLost:true` 的 launched 绝不能当可用锚点
 * ——拿尸体的会话 id 再续一次只会再烧一个槽位。下面那三个字面条件是**逐字抄**调度器那段而不是 import 它
 * （D12：worker/observer 的模块图不得静态依赖 fleet-scheduler.mjs）；同源由 observer.test.mjs 的对拍用例
 * 钉住——改调度器那段而不改这里，那条用例就红。
 *
 * 为什么只投影 launched：调度侧只从最后一条 'launched' 取锚点（fleet-scheduler.mjs:319-324），而
 * `agent.status.changed` 的追加行、headless_result / usage 相关行的 payload 里也可能出现 sessionId。
 * 把它们一并投影，板面就会把一条认领从没读过的会话 id 说成「这一轮的续跑锚点」。
 *
 * 真机账（生产库 346 条 launched 里 151 条 payload.sessionId 为 null）：**「没有锚点」是常态**——
 * 无头首轮派发天生拿不到会话 id（fleet-scheduler.mjs:293），要等 result 回流才补。所以 null 只说
 * 「这一条没有可用锚点」；至于「本来就没有」与「D84 判它失效」，这一列分不出来（位移只落 audit，
 * 不落 events），分档由板面按证据做，见 editor/board.tsx 的 runGroupsOf。
 * @param {{ kind?: string, payload?: { sessionId?: unknown, sessionLost?: unknown }|string|null }|null|undefined} event
 *   store 事件行（listEvents 契约口径；payload 解析不出对象时按「没有这一列」处理）
 * @returns {string|null|undefined} 会话锚点 id；确认无可用锚点为 null；无从得知时 undefined
 */
export function eventSessionId(event) {
  if (event?.kind !== 'launched') {return undefined}
  const payload = event?.payload
  if (payload === null || typeof payload !== 'object') {return undefined}
  if (!Object.hasOwn(payload, 'sessionId')) {return undefined}
  // D84（以下三个字面条件与 fleet-scheduler.mjs:328-332 逐字同源，别改一个字符）。
  const lostSession = payload.sessionLost === true
  const sessionId =
    !lostSession && typeof payload.sessionId === 'string' && payload.sessionId !== ''
      ? payload.sessionId
      : null
  return sessionId
}

/**
 * TaskEventView.sessionLost（S5d：把「锚点被 D84 判失效」从 sessionId 的那一档 null 里拆出来）：
 * **只**认 kind='launched' 的 payload.sessionLost 键，三态口径与 eventSessionId / eventRunId /
 * taskParentTaskId 完全同一套（键在 → 布尔；行上没 payload 对象 / payload 没这个键 → undefined =
 * 「无从得知」）。
 *
 * 为什么非 launched 必须是 undefined 而不是 false：false 是一条**肯定结论**（「这一条确认没失效」），
 * 而别的 kind 的行根本没有参与 D84 判定（调度侧只从最后一条 launched 取锚点），板面一旦读到 false
 * 就有依据说「这一轮没失效」——那是拿「没这一列」冒充「查过且没问题」，跟 parentTaskId / runId /
 * sessionId 三列一起立的规矩相反。
 *
 * 失效判据仍是**逐字抄**调度器那段而不是 import 它（D12：worker/observer 的模块图不得静态依赖
 * fleet-scheduler.mjs）；同源由 observer.test.mjs 里那条对拍用例钉住（与 eventSessionId 同一套）。
 * 证据就在 launched 行自己的 payload 里，所以这一列不需要 audit、不需要额外请求面。
 * @param {{ kind?: string, payload?: { sessionLost?: unknown }|string|null }|null|undefined} event
 *   store 事件行（listEvents 契约口径；payload 解析不出对象时按「没有这一列」处理）
 * @returns {boolean|undefined} launched 投影后的失效判据；无从得知时 undefined
 */
export function eventSessionLost(event) {
  if (event?.kind !== 'launched') {return undefined}
  const payload = event?.payload
  if (payload === null || typeof payload !== 'object') {return undefined}
  if (!Object.hasOwn(payload, 'sessionLost')) {return undefined}
  // D84（这一行与 fleet-scheduler.mjs:328 逐字同源，别改一个字符）。
  const lostSession = payload.sessionLost === true
  return lostSession
}

/**
 * ── D47：failed 的读侧分类（不改 schema、不改写侧、不回填历史行）──────────────────
 *
 * 状态列只有一个 `failed`，看板于是把「人做的决定」和「真出事了」混成同一种红。真相本来就在
 * events 的 transition payload 里（reason + actor），缺的只是投影：这里把它映射成闭集枚举，
 * 并与**原文 reason 并存**——枚举给显示层分色，原文给审计留证据（事后还能复盘某条红当时为什么是那个颜色）。
 *
 * 与 HOST_ENV_NOISE 同理，这是**刻意的双份实现**：显示层那份在 editor/board-projection.mjs
 * （editor frame 不能 import worker 模块，shared/ 契约又不许动），改表必须两边一起改，对拍由测试钉死。
 *
 * 表外 reason 一律落 'unclassified'：既不默默算人工、也不默默算故障，显示层给它独立的
 * 「原因未登记」徽标——否则将来新增一个 reason 就把两类又混回一类，而且没人会发现。
 *
 * `rejected` 与 `review_rejected` 同族不同义（派发前驳回 = 从没跑起来；验收驳回 = 跑完被打回，
 * 写侧 worker/host/task-actions.mjs 的三元分叉是刻意的）：**分类轴可以相同，文案轴必须分开**，
 * 所以这里只给同类，人话标签留给显示层按 reason 出。
 */
export const FAIL_CLASSES = Object.freeze([
  'human_decision',
  'dispatch_failure',
  'runtime_failure',
  'unclassified'
])

/** reason → 分类。真机 46 条 failed 行的末次 transition 全覆盖（兜底率实测见 observer.test.mjs 的 D47 段）。 */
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

/**
 * 闭集映射；空串/非串/表外全落 'unclassified'，不许猜边。
 * @param {unknown} reason
 * @returns {string} FAIL_CLASSES 之一
 */
export function failClassOf(reason) {
  const key = typeof reason === 'string' ? reason.trim() : ''
  const mapped = key === '' ? undefined : FAIL_CLASS_BY_REASON[key]
  return typeof mapped === 'string' ? mapped : 'unclassified'
}

/**
 * failed 行的三字段投影（TaskView.failClass / failReason / failActor）。
 * events 是 store 时间线（旧→新）；**一条 transition 都没有**（老库形状）时返回 null，
 * 三个字段整体缺省而不是写空串——空串会被显示层读成「原因是空」，缺省才是「这条没投影过」。
 * @param {Array<{ kind: string, payload: object|null }>|null|undefined} events
 * @returns {{ failClass: string, failReason: string, failActor: string }|null}
 */
export function failProjectionOf(events) {
  const list = Array.isArray(events) ? events : []
  let transition = null
  for (const event of list) {
    if (event?.kind === 'transition') {transition = event}
  }
  if (transition === null) {return null}
  const reason =
    typeof transition.payload?.reason === 'string' ? transition.payload.reason.trim() : ''
  const actor = typeof transition.payload?.actor === 'string' ? transition.payload.actor.trim() : ''
  return { failClass: failClassOf(reason), failReason: reason, failActor: actor }
}

/**
 * 创建 observer。
 * @param {Object} input
 * @param {FleetStoreLike} input.store Store 契约实现（见 shared/fleet-store-contract.mjs）。
 * @param {import('../host/orca-host.mjs').FleetOrcaHost} input.host host 桥。
 * @param {(payload: unknown) => void|Promise<void>} input.post 推送通道（main 注入
 *   `(payload) => orca.panels.post(EVENTS.state, payload)`）。
 * @param {() => number} [input.now] 毫秒时钟，测试可注入假时钟。
 * @param {number} [input.pollIntervalMs] 轮询间隔，默认 10_000。
 * @param {number} [input.rateWindowMs] 限速窗口，默认 10_000。
 * @param {number} [input.rateMaxPosts] 窗口内最多 post 条数，默认 200。
 * @param {number} [input.maxBytes] post 字节上限，默认 256KiB。
 * @param {number} [input.projectLimit] projects[].limit 的默认值，默认 3。
 * @param {number} [input.globalCap] FleetSnapshot.globalCap（调度器 globalLimit，默认 8）。
 * @param {((input: { worktreePath: string, base: string|null }) => Promise<string|null>)|null}
 *   [input.getDiffStat] diffStat 提供器（main 注入 worker/host/git-diffstat.mjs 的实现）；
 *   仅对 wait_review/done 且已知 worktreePath 的任务调用，缺省/抛错一律按 null 处理。
 * @param {number} [input.diffFailureTtlMs] diffStat 计算失败结果的缓存时长，默认 60_000。
 * @param {((input: { worktreePath: string, base: string }) => Promise<string[]|null>)|null}
 *   [input.getCommitSubjects] F-401 提交标题读取器，默认 worker/host/change-summary.mjs 的 git log 实现
 *   （受同一把 allowLocalDirectGit 闸门管）；置 null 即默认，测试注入假实现。
 * @param {number} [input.changeSummaryLimit] 一轮轮询最多归档几条变更概要，默认 4。
 * @param {((payload: { terminalId: string, paneKey: string, state: 'done', receivedAt: number,
 *   sessionId?: string }) => void|Promise<void>)|null} [input.onAgentEvent] D11 收口出口：由 main
 *   注入成既有的 agent.status.changed 转发路径（把对账命中的 done 交回事件路径收口）。缺省 null 时
 *   只记审计、绝不自行改任务状态。payload 与宿主 agent.status.changed 兼容（terminalId/state）。
 * @param {((observation: { taskId: string, state: string, terminalId: string, paneKey: string,
 *   sessionId?: string }) => void|Promise<void>)|null} [input.onAgentObservation] D17：running 任务
 *   在轮询里观察到的 working/blocked/waiting，交给 main 喂收口 latch（事件丢失时的兜底）。缺省 null
 *   即不喂；observer 只调用，不迁移状态、不改对账判据。
 * @returns {Observer}
 */
export function createObserver({
  store,
  host,
  post,
  now = Date.now,
  pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
  rateWindowMs = RATE_WINDOW_MS,
  rateMaxPosts = RATE_MAX_POSTS,
  maxBytes = POST_BYTE_LIMIT,
  projectLimit = 3,
  globalCap = DEFAULT_GLOBAL_CAP,
  getDiffStat = null,
  diffFailureTtlMs = DEFAULT_DIFF_FAILURE_TTL_MS,
  getCommitSubjects = null,
  changeSummaryLimit = CHANGE_SUMMARY_POLL_LIMIT,
  onAgentEvent = null,
  onAgentObservation = null
}) {
  if (!store || typeof store.listTasks !== 'function') {
    throw new TypeError(
      'createObserver 需要 store（至少实现 listTasks，见 fleet-store-contract.mjs）'
    )
  }
  if (
    !host ||
    typeof host.workspace?.list !== 'function' ||
    typeof host.agent?.list !== 'function'
  ) {
    throw new TypeError('createObserver 需要 host（createOrcaHost 的返回值）')
  }
  if (typeof post !== 'function') {
    throw new TypeError('createObserver 需要 post(payload) 推送函数')
  }
  if (getDiffStat !== null && typeof getDiffStat !== 'function') {
    throw new TypeError('createObserver: getDiffStat 必须是函数或 null')
  }
  if (!Number.isFinite(globalCap) || globalCap < 0) {
    throw new TypeError('createObserver: globalCap 必须是非负数字')
  }
  if (getCommitSubjects !== null && typeof getCommitSubjects !== 'function') {
    throw new TypeError('createObserver: getCommitSubjects 必须是函数或 null')
  }
  if (onAgentEvent !== null && typeof onAgentEvent !== 'function') {
    throw new TypeError('createObserver: onAgentEvent 必须是函数或 null')
  }
  if (onAgentObservation !== null && typeof onAgentObservation !== 'function') {
    throw new TypeError('createObserver: onAgentObservation 必须是函数或 null')
  }

  // F-401 变更概要归档：拿到过提交就写一次即止；「0 提交」那条（D36：收口后 agent 才提交）按
  // maxRevisions + refreshTtlMs 有界刷新。挂在轮询上等价于挂在 running→wait_review 迁移上，而迁移
  // 在 scheduler 里拿不到 diffStat（概要与看板同源才有效）。
  const archiveChangeSummaries = createChangeSummaryArchiver({
    store,
    collectCommits: getCommitSubjects ?? createCommitSubjects(),
    getDiffStat,
    now,
    limit: changeSummaryLimit
  })

  /** @type {number[]} 已 post 的时间戳（滑动窗口；数组而非 Set：同一毫秒的多次 post 也要计数）。 */
  const postTimes = []
  /** @type {Map<string, { unseen: boolean, notes: Array<{ at: string, text: string }> }>} */
  const overlayByTask = new Map()
  /** @type {Map<string, { key: string, value: string|null, at: number }>} taskId → diffStat 缓存：
   *  key 绑 worktreePath/base/updatedAt（任务行一变就失效）；成功值缓存到 key 变化为止，
   *  失败（null）按 diffFailureTtlMs 过期后重试。 */
  const diffStatCache = new Map()
  /** @type {Array<{ id: string, kind: 'worktree'|'folder', name: string, project?: string|null,
   *  projectId?: string|null, branch: string|null, status?: { state: string } }>} 最近一次轮询的 workspace 行。 */
  let workspaceRows = []
  let agentsRows = []
  /** D11 对账去重：已处理过的 `${taskId}\u0000${stateStartedAt}`，同一任务同一回合只收口一次。 */
  const reconciledKeys = new Set()
  /** D14 按 workspace 查询失败去重：workspaceId → 上次审计过的错误文本（成功即清）。 */
  const reconcileWorkspaceErrors = new Map()
  /** D14 旧宿主不认 `agents.list { workspaceId }`（invalid_params）：永久退回无参兜底，不再白调。 */
  let workspaceScopedListUnsupported = false
  /** D14 上一轮解析不到 workspace 的 running 任务 id：新增的才记兜底审计，避免每轮刷屏。 */
  let unresolvedWorkspaceTaskIds = new Set()
  let reconciledCount = 0
  let revision = 0
  let postedCount = 0
  let droppedCount = 0
  let eventsReceived = 0
  let truncatedLast = false
  let needsResend = false
  /**
   * F-756：上一帧**送达成功**（post 没抛）的内容读数，摘要 = 整帧去掉 revision 的 JSON 序列化
   * （raw 由字面量组装、键序固定，即稳定序列化；客户端会读的字段一个都不排除）。代价是每轮多一次
   * 整帧 stringify（200 行量级亚毫秒），换掉一次桥推送 + 一次 740KB 全量重拉 + 一次全量 DOM 重建。
   * null = 还没有送达过任何帧（首帧必发）。
   * @type {{ digest: string, bytes: number, truncated: boolean }|null}
   */
  let lastDeliveredFrame = null
  let lastPollAt = null
  let lastError = null
  /** @type {{ code: string, message: string, since: string }|null} 进行中的宿主门禁事故（粘住到一轮全绿轮询）。 */
  let hostIssue = null
  /** 本次宿主门禁事故连续失败的轮数（observer.host_recovered 审计用）。 */
  let hostDeniedPolls = 0
  /**
   * 上一轮轮询读到的项目占槽明细（store.listSlotOccupancy 结果）。null = 不可用（缺方法 / 读失败），
   * 快照随后整体省略 starvation 可选字段（与 truncated / hostIssue 的增量先例一致）。
   * @type {Array<object>|null}
   */
  let slotOccupancy = null
  /**
   * F-724：上一轮轮询读到的本机会话行（hostSessionRowsOf 归一后的形状）。null = 没读到
   * （无能力 / 读失败 / 还没跑过轮询），快照随后整体省略 hostSessions 字段。
   * @type {Array<object>|null}
   */
  let hostSessionRows = null
  /** 上一次会话读取失败的错误文本（成功即清）：同一条失败只审计一次，避免每轮刷屏（同 D14 去重口径）。 */
  let hostSessionFailure = null
  let timer = null
  let polling = false

  /** @param {string} kind @param {unknown} detail */
  const audit = async (kind, detail) => {
    try {
      await store.appendAudit?.(kind, detail)
    } catch {
      // 审计失败不阻塞观察。
    }
  }

  /**
   * store 调用兜底：契约方法意外抛错（含同步抛错）不拖垮整帧快照。
   * @template T
   * @param {T|undefined} value
   * @param {T} fallback
   * @returns {Promise<T>}
   */
  const safe = (value, fallback) =>
    Promise.resolve()
      .then(() => value)
      .catch(() => fallback)

  /**
   * 读一次项目占槽明细（D8 快照可见性）。缺方法 / 同步抛 / 异步抛 / 非数组一律返回 null：
   * 失败的吞错语义与轮询一致（不影响发帧），且**不写审计**（记账由调度器负责，避免重复）。
   * @returns {Promise<Array<object>|null>}
   */
  const readSlotOccupancy = async () => {
    if (typeof store.listSlotOccupancy !== 'function') {return null}
    try {
      const rows = await store.listSlotOccupancy()
      return Array.isArray(rows) ? rows : null
    } catch {
      return null
    }
  }

  /**
   * F-724：读一次本机会话清单，结果留在 hostSessionRows（每轮轮询恰好一次，与 slotOccupancy 同拍）。
   * 三条出口都**不抛**（轮询不能因宿主挂掉）：
   * - 无能力（宿主 <1.9 / manifest 没声明 history:read，`host.has` 回 false；或这版 wrapper 没这个方法）
   *   → **不调**，hostSessions 整体缺省，也不审计（缺能力不是故障，旧宿主每天都在这儿）。
   * - 读失败（抛错 / 形状不对）→ 字段缺省 + 一条 observer.host_sessions_unavailable 审计，
   *   同一错误连续多轮只写一条（换错误文本才再写；成功后清，再失败算新事故）。
   * - 读到 → 归一行数组（可以是空数组 = 本机确实没有会话）。
   * @returns {Promise<void>}
   */
  const readHostSessions = async () => {
    const supported =
      typeof host.agent?.listSessions === 'function' && host.has?.('agent.listSessions') !== false
    if (!supported) {
      hostSessionRows = null
      hostSessionFailure = null
      return
    }
    let failure = null
    let rows = null
    try {
      const result = await host.agent.listSessions({ limit: HOST_SESSIONS_SCAN_LIMIT })
      rows = hostSessionRowsOf(result)
      if (rows === null) {failure = 'agent.listSessions 返回形状不对（缺 sessions 数组）'}
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error)
    }
    if (failure !== null) {
      hostSessionRows = null
      const message = String(failure).slice(0, HOST_ISSUE_MESSAGE_MAX)
      if (message !== hostSessionFailure) {
        hostSessionFailure = message
        await audit('observer.host_sessions_unavailable', { message })
      }
      return
    }
    hostSessionRows = rows
    hostSessionFailure = null
  }

  /**
   * D11 对账候选：status=running 且时间线有 launched 的任务，附上「当前回合」的终端键与
   * 可解析 workspace 的线索（launched.runId / 任务行的 worktreePath）。
   * 取最近一条 launched（F-206 续跑会追加新 launched），只认当前回合的 pane——老回合的 pane
   * 已 done 不能代表当前回合结束，否则续跑后会被旧终端的 done 提前误收口。
   * 读失败一律吞成空：对账是兜底，不能拖垮轮询。
   * @returns {Promise<Array<{ taskId: string, status: string, paneKey: string|null, terminalId: string|null,
   *   runId: string|null, worktreePath: string|null }>>}
   */
  const collectRunningTaskPanes = async () => {
    let rows = []
    try {
      rows = (await store.listTasks()) ?? []
    } catch {
      return []
    }
    const out = []
    for (const row of rows) {
      if (row?.status !== 'running') {continue}
      let events = []
      try {
        events = (await store.listEvents?.(row.id)) ?? []
      } catch {
        events = []
      }
      let paneKey = null
      let terminalId = null
      let runId = null
      const anchor = lastLaunchedEvent(events)
      if (anchor) {
        const payload = anchor.payload ?? {}
        if (typeof payload.paneKey === 'string' && payload.paneKey !== '') {paneKey = payload.paneKey}
        if (typeof payload.terminalId === 'string' && payload.terminalId !== '') {
          terminalId = payload.terminalId
        }
        if (typeof payload.runId === 'string' && payload.runId !== '') {runId = payload.runId}
      }
      const worktreePath =
        typeof row.worktreePath === 'string' && row.worktreePath.trim() !== ''
          ? row.worktreePath.trim()
          : null
      out.push({ taskId: row.id, status: row.status, paneKey, terminalId, runId, worktreePath })
    }
    return out
  }

  /**
   * D11 + D14：先用无参 agents.list（焦点 workspace）兜底，再对「仍有 running 任务的 workspace」
   * 逐个追加 `agents.list { workspaceId }`，合并后统一对账。命中「agent done 但任务还 running」时，
   * 先落一条 reconcile.agent_done 审计；若注入了 onAgentEvent，再把收口交回既有 agent.status.changed
   * 事件路径（状态机仍归 scheduler，observer 自己不迁移状态）。回调缺失时只记审计、绝不改状态。
   * 同一任务同一 stateStartedAt 只处理一次（进程内去重）。任何异常吞掉，不影响本轮轮询。
   *
   * 降级：单个 workspace 查询失败只跳过该 workspace（记一次去重审计），其余 workspace 与无参兜底
   * 照常；旧宿主不认 workspaceId 参数（invalid_params）则本进程永久退回无参调用。绝不据查询失败
   * 或解析不到 workspace 判任务失败/丢失——它们只是本轮不参与对账。
   * @param {Array<object>} focusAgents 本轮无参 agents.list 的返回（可能为空）
   * @returns {Promise<void>}
   */
  const reconcileAgents = async (focusAgents) => {
    let tasks = []
    try {
      tasks = await collectRunningTaskPanes()
    } catch {
      return
    }
    const scopedTaskIds = new Map()
    const unresolved = new Set()
    for (const task of tasks) {
      if (!task.paneKey && !task.terminalId) {continue} // 无头/没有终端可对账
      const workspaceId = resolveAgentTaskWorkspaceId(task, workspaceRows)
      if (workspaceId === null) {
        unresolved.add(task.taskId)
        continue
      }
      const group = scopedTaskIds.get(workspaceId)
      if (group) {group.push(task.taskId)}
      else {scopedTaskIds.set(workspaceId, [task.taskId])}
    }
    const agents = Array.isArray(focusAgents) ? [...focusAgents] : []
    if (!workspaceScopedListUnsupported) {
      for (const [workspaceId, taskIds] of scopedTaskIds) {
        try {
          const rows = (await host.agent.list({ workspaceId }))?.agents
          if (Array.isArray(rows)) {agents.push(...rows)}
          reconcileWorkspaceErrors.delete(workspaceId)
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          if (workspaceIdParamUnsupported(error)) {
            // 旧宿主：workspaceId 参数本身不被接受，后续 workspace 都会同样失败——不再白调。
            workspaceScopedListUnsupported = true
            await audit('reconcile.workspace_fallback', {
              reason: 'workspaceId_unsupported',
              workspaceId,
              taskIds,
              message
            })
            break
          }
          if (reconcileWorkspaceErrors.get(workspaceId) !== message) {
            reconcileWorkspaceErrors.set(workspaceId, message)
            await audit('reconcile.workspace_error', { workspaceId, taskIds, message })
          }
        }
      }
    }
    const newUnresolved = [...unresolved].filter(
      (taskId) => !unresolvedWorkspaceTaskIds.has(taskId)
    )
    if (newUnresolved.length > 0) {
      await audit('reconcile.workspace_fallback', {
        reason: 'workspace_unresolved',
        taskIds: newUnresolved,
        fallback: 'agents.list() 焦点 workspace'
      })
    }
    unresolvedWorkspaceTaskIds = unresolved
    // D17：把 running 任务在轮询里看到的 working/blocked/waiting 交给 main 喂收口 latch
    // （事件丢失时只靠轮询也能放行收口）。匹配口径与 reconcileAgentDone 相同，只喂观察，
    // 不改对账判据、不迁移状态。
    if (typeof onAgentObservation === 'function') {
      for (const task of tasks) {
        const keys = [task.terminalId, task.paneKey].filter(
          (value) => typeof value === 'string' && value !== ''
        )
        if (keys.length === 0) {continue}
        for (const agent of agents) {
          if (agent === null || typeof agent !== 'object') {continue}
          if (!NON_DONE_AGENT_STATES.includes(agent.state)) {continue}
          if (typeof agent.terminalId !== 'string' || agent.terminalId === '') {continue}
          if (!keys.includes(agent.terminalId)) {continue}
          try {
            await onAgentObservation({
              taskId: task.taskId,
              state: agent.state,
              terminalId: agent.terminalId,
              paneKey: agent.terminalId,
              ...(typeof agent.sessionId === 'string' && agent.sessionId !== ''
                ? { sessionId: agent.sessionId }
                : {})
            })
          } catch {
            // 喂 latch 失败只影响该任务本轮的兜底，不影响对账/发帧。
          }
          break // 一个任务每轮喂一条即可（同回合重复喂是幂等的）。
        }
      }
    }
    let hits = []
    try {
      hits = reconcileAgentDone({ tasks, agents })
    } catch {
      return
    }
    for (const hit of hits) {
      const key = `${hit.taskId}\u0000${hit.stateStartedAt ?? ''}`
      if (reconciledKeys.has(key)) {continue}
      reconciledKeys.add(key)
      reconciledCount += 1
      await audit('reconcile.agent_done', {
        taskId: hit.taskId,
        terminalId: hit.terminalId,
        state: hit.state,
        stateStartedAt: hit.stateStartedAt,
        source: 'agents.list',
        ...(hit.sessionId === undefined ? {} : { sessionId: hit.sessionId })
      })
      if (typeof onAgentEvent === 'function') {
        try {
          // 与宿主 agent.status.changed 兼容：既有转发路径的 resolveAgentEventTaskId 认 terminalId/paneKey。
          await onAgentEvent({
            terminalId: hit.terminalId,
            paneKey: hit.terminalId,
            state: 'done',
            receivedAt: now(),
            ...(hit.sessionId === undefined ? {} : { sessionId: hit.sessionId })
          })
        } catch {
          // 事件路径失败不回灌轮询；同一回合已去重，不再重试（避免刷屏）。
        }
      }
    }
  }

  /**
   * 快照字段 starvation（D8）：把上一轮占槽明细投影成项目级饥饿列表。
   * projectName / projectLimit 取本轮快照的项目（该项目的 limit，拿不到退回 3）；
   * 无饥饿或明细不可用时返回空数组，调用方据此整体省略可选字段。纯投影，任何失败都吞掉。
   * @param {Array<{ id: string, name: string, limit: number }>} projects
   * @returns {Array<{ projectId: string, projectName: string, projectLimit: number, blockedCount: number,
   *   oldestQueuedAt: string|null, holders: Array<{ taskId: string, status: string, title: string, ageSec: number|null }> }>}
   */
  const starvationFor = (projects) => {
    if (!Array.isArray(slotOccupancy)) {return []}
    try {
      const starved = computeStarvation(slotOccupancy, { projectLimit, nowMs: now() })
      if (starved.length === 0) {return []}
      const byId = new Map(projects.map((project) => [project.id, project]))
      return starved.map((entry) => {
        const project = byId.get(entry.projectId)
        const limit = project !== undefined && Number.isFinite(project.limit) ? project.limit : 3
        return {
          projectId: entry.projectId,
          projectName: project?.name ?? entry.projectId,
          projectLimit: limit,
          blockedCount: entry.blockedCount,
          oldestQueuedAt: entry.oldestQueuedAt,
          holders: entry.holders
        }
      })
    } catch {
      return []
    }
  }

  /**
   * 三态终点：finishedAt 可解析就用它（已结束任务的时长不再随 now 涨）；null / 字段整体缺席
   * （老库、替身）退回 now()——「不知道何时结束」不等于「0 结束」。
   * @param {string|null} startedAt
   * @param {number} nowMs
   * @param {string|null|undefined} finishedAt
   */
  const elapsedMs = (startedAt, nowMs, finishedAt) => {
    if (!startedAt) {return 0}
    const start = Date.parse(startedAt)
    if (!Number.isFinite(start)) {return 0}
    const end = typeof finishedAt === 'string' ? Date.parse(finishedAt) : Number.NaN
    return Math.max(0, (Number.isFinite(end) ? end : nowMs) - start)
  }

  /** @param {string} status @returns {TaskView['needsYou']} */
  const needsYouFor = (status) => {
    if (status === 'pending_approval') {return { kind: 'approve', question: null }}
    if (status === 'paused') {return { kind: 'paused', question: null }}
    return null
  }

  /**
   * TaskView.review：wait_review / done 两态都有（评审关口 + 交付档案）。
   * diffStat 优先用 PR 通道落库的 TaskRow.diffStat（setTaskReview，权威值）；否则用注入的
   * getDiffStat 现算结果（build 阶段算好传入）；两者都没有 → null。prUrl 只来自 TaskRow.prUrl。
   * @param {TaskRow} row
   * @param {string|null} diffStat build 阶段算好的 diffStat（可能为 null）
   * @returns {TaskView['review']}
   */
  const reviewFor = (row, diffStat) => {
    if (row.status !== 'wait_review' && row.status !== 'done') {return null}
    return {
      diffStat: row.diffStat ?? diffStat ?? null,
      prUrl: row.prUrl ?? null
    }
  }

  /**
   * wait_review/done 且已知 worktree 绝对路径的任务 → `git diff --shortstat <base>...HEAD` 摘要。
   * TaskRow.diffStat（PR 通道 setTaskReview 落库）存在时直接用它，不 spawn git；否则调注入的
   * getDiffStat（worker/host/git-diffstat.mjs，内部任何失败都返回 null）并缓存：
   * key 绑 worktreePath+base+updatedAt（任务行一变即失效），失败值按 diffFailureTtlMs 过期重试。
   * 其它状态 / 未注入 getDiffStat / 没有 worktreePath → null。
   * @param {TaskRow} row
   * @returns {Promise<string|null>}
   */
  const diffStatFor = async (row) => {
    if (typeof getDiffStat !== 'function') {return null}
    if (row.status !== 'wait_review' && row.status !== 'done') {return null}
    if (row.diffStat != null) {return row.diffStat}
    const worktreePath = typeof row.worktreePath === 'string' ? row.worktreePath.trim() : ''
    if (worktreePath === '') {return null}
    const key = `${worktreePath}\u0000${row.base ?? ''}\u0000${row.updatedAt ?? ''}`
    const hit = diffStatCache.get(row.id)
    if (hit && hit.key === key && (hit.value !== null || now() - hit.at < diffFailureTtlMs)) {
      return hit.value
    }
    let value = null
    try {
      value = await getDiffStat({ worktreePath, base: row.base ?? null })
    } catch {
      value = null // 提供器抛错也按失败处理：快照不能被打崩。
    }
    diffStatCache.set(row.id, {
      key,
      value: typeof value === 'string' && value !== '' ? value : null,
      at: now()
    })
    return diffStatCache.get(row.id).value
  }

  /**
   * lastEvent 摘要（D65：前缀语义收口）。
   * 前缀**只取事件自己的 kind**，绝不取 payload.source——source 是来源词
   * （scheduler/host/user/agent，见 worker/store/fleet-store.mjs 的 EVENT_SOURCES），
   * 拿它当前缀会拼出「看着像 `kind: text`、其实那个 kind 从没登记过」的串，正好绕过显示层
   * 的 kind 分支，把宿主终端原文当进展露到卡片上（真机 T-116）。
   * 正文先过 stripHostEnvNoise：全是提示符/纯路径时退化成裸 kind，交显示层处置
   * （卡片隐去、抽屉给中文标签），不产出「kind: （空）」这种空壳。
   * @param {{ kind: string, payload: object|null, at: string }|undefined} last @returns {string|null}
   */
  const summarizeEvent = (last) => {
    if (!last) {return null}
    const kind = typeof last.kind === 'string' ? last.kind.trim() : ''
    if (kind === '') {return null}
    const payload = last.payload ?? {}
    const text = payload.text ?? payload.reason ?? ''
    const body = stripHostEnvNoise(String(text)).slice(0, LAST_EVENT_TEXT_MAX)
    if (body === '') {return kind}
    return `${kind}: ${body}`
  }

  /**
   * TaskView.paneKey：任务时间线最近一条 'launched' 事件的 paneKey（= orca terminalId）。
   * 与 task-actions inject/answer/focus 的终端定位同一机制（调度器 dispatch 落库 { runId, paneKey }）；
   * 只读投影，供编辑器的「聚焦终端」按钮（F-503）。没有 launched 记录 / paneKey 缺失 → null。
   * @param {Array<{ id: number, kind: string, payload: object|null, at: string }>} events 旧→新
   * @returns {string|null}
   */
  const paneKeyFor = (events) => {
    const paneKey = lastLaunchedEvent(events)?.payload?.paneKey
    return typeof paneKey === 'string' && paneKey !== '' ? paneKey : null
  }

  /**
   * @param {TaskRow} row
   * @param {{ turns: number|null, tokens: number|null }|null} usage
   * @param {Array<{ id: number, taskId: string, kind: string, payload: object|null, at: string }>} events
   *   store 时间线（旧→新，listEvents 契约口径）；events 字段取最近 20 条反转成新→旧。
   *   D83：先过 dedupeEventRows——存量重复行（写入侧幂等键之前落的 659 行）不该挤掉真事件，
   *   每张卡只有 20 个位子，同一段终端输出的第 3 份拷贝占一个就少看一条真东西。
   * @param {string|null} diffStat build 阶段算好的 diffStat（未算为 null）
   * @returns {TaskView}
   */
  const toTaskView = (row, usage, rawEvents, diffStat) => {
    const events = dedupeEventRows(rawEvents)
    const last = events.length ? events.at(-1) : null
    const overlay = overlayByTask.get(row.id)
    const lastNote = overlay?.notes.length ? overlay.notes.at(-1) : null
    // 外部 agent 事件只在比最后一条 store 时间线新时才顶替 lastEvent。
    const noteWins =
      lastNote !== null &&
      (!last || Date.parse(lastNote.at) > Date.parse(last.at) || Number.isNaN(Date.parse(last.at)))
    // F-106：行上带 depends_on 列才投影；老库/替身没这列 → 字段缺省（undefined 不写进视图）。
    const dependsOn = taskDependsOn(row)
    // F-701：同上口径投影血缘列；null = 确认无父，缺省 = 这一列无从得知，两者不能互相冒充。
    const parentTaskId = taskParentTaskId(row)
    // D47：只有 failed 行才需要失败分类；done/paused 的 transition 是「通过」「暂停」，不是故障原因。
    const fail = row.status === 'failed' ? failProjectionOf(events) : null
    return {
      id: row.id,
      title: row.title,
      status: row.status,
      lane: laneForStatus(row.status),
      projectId: row.projectId,
      agentKind: row.agentKind,
      base: row.base ?? null,
      branch: row.branch ?? null,
      worktreeName: row.worktreeName ?? null,
      startedAt: row.startedAt ?? null,
      updatedAt: row.updatedAt,
      elapsedMs: elapsedMs(row.startedAt, now(), row.finishedAt),
      timeoutSec: row.timeoutSec ?? null,
      usage: { turns: usage?.turns ?? null, tokens: usage?.tokens ?? null },
      needsYou: needsYouFor(row.status),
      review: reviewFor(row, diffStat),
      paneKey: paneKeyFor(events),
      ...(dependsOn === undefined ? {} : { dependsOn }),
      ...(parentTaskId === undefined ? {} : { parentTaskId }),
      ...(fail === null ? {} : fail),
      lastEvent: noteWins ? lastNote.text : summarizeEvent(last),
      unseen: overlay?.unseen ?? false,
      // 时间线：最近 20 条（新→旧），text 用 eventViewText 摘要（≤512，无文本为空串）。
      // runId（F-707）：行上带 run 归属列才投影，缺列时整个字段不写（板面据此判「无从分组」）。
      // sessionId（S5b）：只有 launched 行、且过了 D84 闸门才投影（非 launched 一律字段缺省）。
      // sessionLost（S5d）：同一行 payload 上的失效判据，三态同口径（非 launched 字段缺省，不写 false）。
      events: events
        .slice(-EVENT_VIEW_MAX)
        .reverse()
        .map((event) => {
          const runId = eventRunId(event)
          const sessionId = eventSessionId(event)
          const sessionLost = eventSessionLost(event)
          return {
            kind: event.kind,
            text: eventViewText(event),
            at: event.at,
            ...(runId === undefined ? {} : { runId }),
            ...(sessionId === undefined ? {} : { sessionId }),
            ...(sessionLost === undefined ? {} : { sessionLost })
          }
        })
    }
  }

  /**
   * projects = union(workspace 行的 projectId, 任务的 projectId)。
   *
   * D66 口径收口：`active` 是**真实占槽数**（running + wait_review），与它正在比较的
   * `limit`（= 调度器 projectLimit）同源同口径，看板不再把 queued 读成占了名额（不再出现 4/3）。
   * 数据源首选本轮轮询读到的 store.listSlotOccupancy（调度门限走的就是这份明细）；明细不可用
   * （store 缺该方法 / 读失败）时退回同一批任务行按 SLOT_STATUSES 现算——两条通道口径一致。
   * `activeIncludingQueued` 保留 store.countActive 的契约口径（含 queued 的活跃任务数），
   * 排队量不因收口而丢。countActive 本身一字未改：它的口径是别的调用方依赖的契约。
   * @param {TaskView[]} tasks
   * @returns {Promise<FleetSnapshot['projects']>}
   */
  const buildProjects = async (tasks) => {
    /** @type {Map<string, string>} id → name */
    const names = new Map()
    for (const row of workspaceRows) {
      if (row.projectId && !names.has(row.projectId)) {
        names.set(row.projectId, row.project ?? row.projectId)
      }
    }
    for (const task of tasks) {
      if (!names.has(task.projectId)) {names.set(task.projectId, task.projectId)}
    }
    /** @type {Map<string, number>} id → 占槽数 */
    const occupied = new Map()
    if (Array.isArray(slotOccupancy)) {
      for (const entry of slotOccupancy) {
        if (typeof entry?.projectId !== 'string') {continue}
        occupied.set(entry.projectId, Array.isArray(entry.holders) ? entry.holders.length : 0)
      }
    } else {
      for (const task of tasks) {
        if (!SLOT_STATUSES.includes(task.status)) {continue}
        occupied.set(task.projectId, (occupied.get(task.projectId) ?? 0) + 1)
      }
    }
    const projects = []
    for (const [id, name] of [...names.entries()].sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0
    )) {
      let activeIncludingQueued = 0
      try {
        activeIncludingQueued = (await store.countActive(id))?.active ?? 0
      } catch {
        activeIncludingQueued = 0
      }
      projects.push({
        id,
        name,
        active: occupied.get(id) ?? 0,
        activeIncludingQueued,
        limit: projectLimit
      })
    }
    return projects
  }

  /**
   * D83 可观测读数：**全库**重复事件行数（`store.countEventDuplicates`，按 task_id+kind+payload
   * 分组，rows = 多出来的行数）。这条是「修了要看得见」的那一半：写入侧的幂等键与本轮高水位入账
   * 只保证以后不再产生，回归时如果没人报数，下一次还是只能人肉翻 events（D53/D60 已吃过这亏）。
   * store 没实现该方法（内存替身 / 老 store）或读失败 → null，快照里整个字段缺省，不虚报 0。
   * @returns {Promise<{ groups: number, rows: number, maxCopies: number, total: number }|null>}
   */
  const eventDupReading = async () => {
    if (typeof store.countEventDuplicates !== 'function') {return null}
    const reading = await safe(store.countEventDuplicates(), null)
    if (!reading || typeof reading !== 'object') {return null}
    return {
      groups: Number(reading.groups) || 0,
      rows: Number(reading.rows) || 0,
      maxCopies: Number(reading.maxCopies) || 0,
      total: Number(reading.total) || 0
    }
  }

  /** @returns {Promise<{ tasks: TaskView[], projects: FleetSnapshot['projects'], eventDup: object|null, hostSessions: object|null }>} */
  const build = async () => {
    // listTasks 读失败**不吞**：吞成 [] 会组装出一帧「看着合法、其实全空」的全量快照（truncated 都
    // 是缺省），两端拿它整体替换就是把板面清空。抛出即走各自的既有兜底——pollNow 的 emit catch 记
    // observer.emit_error 并本轮不发帧，fleet.snapshot 处理器 reject 则两端 refresh 保留当前快照。
    const rows = await store.listTasks()
    const tasks = []
    // F-724 判重锚点：全部任务时间线里可用 launched 锚点的 sessionId 集合。走 eventSessionId 而不是
    // 自己拆 payload —— 非 launched 不投影、sessionLost===true 过 D84 落 null，与抽屉那条锚点
    // 同一个口径，板面才不会「这行有会话 id」而这里当它没被纳管。
    const managedSessionIds = new Set()
    for (const row of rows) {
      const usage = await safe(store.getUsage?.(row.id), null)
      const events = await safe(store.listEvents?.(row.id), [])
      for (const event of events) {
        const sessionId = eventSessionId(event)
        if (typeof sessionId === 'string' && sessionId !== '') {managedSessionIds.add(sessionId)}
      }
      const diffStat = await diffStatFor(row)
      tasks.push(toTaskView(row, usage, events, diffStat))
    }
    const projects = await buildProjects(tasks)
    const eventDup = await eventDupReading()
    // null = 没读到（无能力 / 读失败 / 还没轮询过）→ 快照整体省略该字段；数组（含空）= 读到了。
    const hostSessions =
      hostSessionRows === null ? null : unmanagedSessionsOf(hostSessionRows, managedSessionIds)
    return { tasks, projects, eventDup, hostSessions }
  }

  /**
   * 256KiB 裁剪：超限先丢非活动任务；仍超限再丢尾巴（保住第一张卡）。
   * @param {FleetSnapshot & { truncated?: boolean }} payload
   * @returns {{ payload: FleetSnapshot & { truncated?: boolean }, truncated: boolean, bytes: number }}
   */
  const fitPost = (payload) => {
    let json = JSON.stringify(payload)
    if (byteLength(json) <= maxBytes) {
      return { payload, truncated: false, bytes: byteLength(json) }
    }
    const activeTasks = payload.tasks.filter((task) => ACTIVE_STATUSES.includes(task.status))
    const trimmed = { ...payload, tasks: activeTasks, truncated: true }
    json = JSON.stringify(trimmed)
    if (byteLength(json) <= maxBytes) {
      return { payload: trimmed, truncated: true, bytes: byteLength(json) }
    }
    const kept = []
    let fitted = trimmed
    for (const task of activeTasks) {
      const candidate = { ...fitted, tasks: [...kept, task] }
      const candidateBytes = byteLength(JSON.stringify(candidate))
      if (candidateBytes > maxBytes && kept.length > 0) {break}
      kept.push(task)
      fitted = { ...fitted, tasks: kept, truncated: true }
    }
    return { payload: fitted, truncated: true, bytes: byteLength(JSON.stringify(fitted)) }
  }

  /** @param {string} json */
  const byteLength = (json) => Buffer.byteLength(json, 'utf8')

  /**
   * 滑动窗口限速。@param {number} nowMs @returns {boolean} true = 放行。
   */
  const admitPost = (nowMs) => {
    let kept = 0
    for (const ts of postTimes) {
      if (ts > nowMs - rateWindowMs) {postTimes[kept++] = ts}
    }
    postTimes.length = kept
    if (postTimes.length >= rateMaxPosts) {return false}
    postTimes.push(nowMs)
    return true
  }

  /**
   * 组装并尝试推送一帧全量快照；内容与上一帧送达的帧相同则不发帧（F-756）。
   * @param {{ force?: boolean }} [options] `force` 保留给将来绕过限速的显式补发；M0 未用。
   * @returns {Promise<{ posted: boolean, revision: number, bytes: number, truncated: boolean,
   *   dropped?: boolean, skipped?: 'unchanged', error?: unknown }>}
   */
  const emit = async (options = {}) => {
    const built = await build()
    revision += 1
    const starvation = starvationFor(built.projects)
    const raw = {
      revision,
      tasks: built.tasks,
      projects: built.projects,
      globalCap,
      // D83 重复行读数（可选字段，纯增量，同 hostIssue / starvation 的先例）：store 读不到时
      // 整体缺省（不虚报 0），编辑器不认识它则忽略。
      ...(built.eventDup ? { eventDup: built.eventDup } : {}),
      // F-724 未纳管本机会话（可选字段，纯增量，同 eventDup 的先例）：没读到才整体缺省。
      ...(built.hostSessions ? { hostSessions: built.hostSessions } : {}),
      // 宿主门禁事故（可选字段，纯增量）：展示面据此升级告警，恢复后整体缺省即「告警收回」。
      ...(hostIssue === null ? {} : { hostIssue }),
      // 项目级饥饿（可选字段，纯增量）：无饥饿时整体缺省，老编辑器忽略即可。
      ...(starvation.length === 0 ? {} : { starvation })
    }
    const digest = JSON.stringify({ ...raw, revision: undefined })
    // F-756：内容与上一帧送达的那帧一致 ⇒ 板面已有的就是这一帧，不发（revision 仍每轮 +1，
    // postedCount / droppedCount 口径不动，needsResend 不置位——没走 post 就没有欠发的东西）。
    if (lastDeliveredFrame !== null && lastDeliveredFrame.digest === digest) {
      return {
        posted: false,
        skipped: 'unchanged',
        revision,
        bytes: lastDeliveredFrame.bytes,
        truncated: lastDeliveredFrame.truncated
      }
    }
    const { payload, truncated, bytes } = fitPost(raw)
    truncatedLast = truncated
    const nowMs = now()
    if (!admitPost(nowMs)) {
      droppedCount += 1
      needsResend = true
      return { posted: false, dropped: true, revision, bytes, truncated }
    }
    try {
      await post(payload)
    } catch (error) {
      lastError = error
      await audit('observer.post_error', {
        message: error instanceof Error ? error.message : String(error)
      })
      return { posted: false, revision, bytes, truncated, error }
    }
    postedCount += 1
    // 每帧都是全量快照：送达即代表被丢帧的状态已补发。
    needsResend = false
    // F-756：只有**送达**才登记摘要——被限速丢弃 / post 抛错的帧客户端没拿到，下一帧照发。
    lastDeliveredFrame = { digest, bytes, truncated }
    return { posted: true, revision, bytes, truncated }
  }

  /**
   * 一轮轮询：刷新 workspace.list / agents.list 缓存后 emit。
   * 宿主错误不抛出（worker 不能因轮询挂掉）：审计 + 记入 stats.lastError，仍用 store 数据发帧。
   * 权限类错误额外置/清快照字段 hostIssue，并各写一次 observer.host_denied / observer.host_recovered
   * 审计（一次事故一条，不是每轮一条）。
   * @returns {Promise<{ ok: boolean, error?: unknown, emit?: { posted: boolean, revision: number } }>}
   */
  const pollNow = async () => {
    lastPollAt = now()
    polling = true
    let error = null
    try {
      workspaceRows = (await host.workspace.list({ includeStatus: true }))?.workspaces ?? []
    } catch (firstError) {
      try {
        // includeStatus 是 1.7 起的参数：旧宿主降级为不带参轮询。
        workspaceRows = (await host.workspace.list({}))?.workspaces ?? []
      } catch (secondError) {
        workspaceRows = []
        error = secondError instanceof Error ? secondError : firstError
      }
    }
    try {
      agentsRows = (await host.agent.list())?.agents ?? []
    } catch (agentError) {
      agentsRows = []
      error = error ?? agentError
    }
    if (error) {
      lastError = error
      await audit('observer.poll_error', {
        message: error instanceof Error ? error.message : String(error)
      })
      // 权限类失败：粘住事故状态（首轮记 since，后续轮只累加轮数），poll_error 审计照旧逐轮写
      // ——吞错语义不变，这里只是**额外**给展示面一个可投影的信号。
      const denial = hostIssueOf(error, new Date(now()).toISOString())
      if (denial !== null) {
        if (hostIssue === null) {
          hostIssue = denial
          hostDeniedPolls = 1
          await audit('observer.host_denied', {
            code: denial.code,
            message: denial.message,
            since: denial.since
          })
        } else {
          hostDeniedPolls += 1
        }
      }
    } else if (hostIssue !== null) {
      // 一轮全绿（workspace.list + agents.list 都通）= 宿主侧授权已恢复：收回信号。
      const cleared = hostIssue
      const polls = hostDeniedPolls
      hostIssue = null
      hostDeniedPolls = 0
      await audit('observer.host_recovered', {
        code: cleared.code,
        since: cleared.since,
        until: new Date(now()).toISOString(),
        polls,
        message: cleared.message
      })
    }
    // D11 + D14：无参 agents.list 兜底，再按 running 任务所在 workspace 追查后统一对账。
    // 单个 workspace 查询失败只跳过该 workspace（记去重审计）；对账本身吞错，不影响归档/发帧。
    await reconcileAgents(agentsRows)
    // F-401：本轮先把 wait_review 的变更概要归档掉，再组装快照（同一次轮询里抽屉就能看到概要）。
    try {
      await archiveChangeSummaries()
    } catch (summaryError) {
      lastError = summaryError
      await audit('observer.change_summary_error', {
        message: summaryError instanceof Error ? summaryError.message : String(summaryError)
      })
    }
    // D8：每轮轮询恰好读一次占槽明细；读失败即本帧无 starvation 字段（吞错、不审计、不影响发帧）。
    slotOccupancy = await readSlotOccupancy()
    // F-724：每轮恰好读一次本机会话（同 slotOccupancy 的节奏）；无能力 / 读失败即本帧无 hostSessions
    // 字段（吞错、不影响发帧），失败另记一条审计。放在 emit 之前，同一轮里快照就带上读数。
    await readHostSessions()
    let result
    try {
      result = await emit()
    } catch (emitError) {
      // build（store 读）失败也不能让 worker 进程被 unhandledRejection 杀掉。
      polling = false
      lastError = emitError
      await audit('observer.emit_error', {
        message: emitError instanceof Error ? emitError.message : String(emitError)
      })
      return { ok: false, error: emitError }
    }
    polling = false
    return { ok: !error, error, emit: { posted: result.posted, revision: result.revision } }
  }

  /**
   * 外部喂入一条 agent 状态事件（main 把 orca 的 `agent.status.changed` 转成此形状）。
   * 带 taskId 且能命中时：置 unseen + lastEvent 覆盖注记，并触发一次 emit（限速兜底）。
   * @param {{ taskId?: string|null, kind?: string, text?: string, state?: string, at?: string }} event
   * @returns {{ matched: boolean }}
   */
  const observeAgentEvent = (event) => {
    eventsReceived += 1
    const taskId = typeof event?.taskId === 'string' && event.taskId ? event.taskId : null
    if (!taskId) {return { matched: false }}
    const at = typeof event.at === 'string' && event.at ? event.at : new Date(now()).toISOString()
    // D65：前缀语义与正文净化都在 summarizeAgentNote 里收口（来源词不当 kind、宿主提示符不进正文）。
    const text = summarizeAgentNote(event)
    const entry = overlayByTask.get(taskId) ?? { unseen: false, notes: [] }
    entry.unseen = true
    entry.notes.push({ at, text })
    if (entry.notes.length > 20) {entry.notes.shift()}
    overlayByTask.set(taskId, entry)
    void emit().catch((error) => {
      lastError = error
    })
    return { matched: true }
  }

  /**
   * 清除任务的 unseen 标记（fleet.action markSeen 用，worker/host/task-actions.mjs 调用）。
   * unseen 与 lastEvent 注记一样是快照层内存态（overlayByTask）：只翻标记，notes 保留
   * （lastEvent 摘要不受影响）；下一次 observeAgentEvent 会重新置 unseen。
   * @param {string} taskId
   */
  const clearSeen = (taskId) => {
    const entry = overlayByTask.get(taskId)
    if (entry) {entry.unseen = false}
  }

  /** 启动轮询（先立即跑一轮，再按 pollIntervalMs 定时；定时器 unref，不阻塞进程退出）。 */
  const start = () => {
    if (timer) {return}
    timer = setInterval(() => {
      void pollNow()
    }, pollIntervalMs)
    timer.unref?.()
    void pollNow()
  }

  /** 停止轮询（测试与 deactivate 用）。 */
  const stop = () => {
    if (timer) {
      clearInterval(timer)
      timer = null
    }
  }

  /** 只读快照（panels 的 fleet.request snapshot 用），不推 post、不推进 revision。 */
  const snapshot = async () => {
    const built = await build()
    const starvation = starvationFor(built.projects)
    return {
      revision,
      tasks: built.tasks,
      projects: built.projects,
      globalCap,
      ...(built.eventDup ? { eventDup: built.eventDup } : {}),
      ...(built.hostSessions ? { hostSessions: built.hostSessions } : {}),
      ...(hostIssue === null ? {} : { hostIssue }),
      ...(starvation.length === 0 ? {} : { starvation })
    }
  }

  /** 观测统计（测试与诊断用）。 */
  const stats = () => ({
    revision,
    posted: postedCount,
    dropped: droppedCount,
    truncatedLast,
    needsResend,
    eventsReceived,
    lastPollAt,
    lastError: lastError instanceof Error ? lastError.message : lastError,
    hostIssue: hostIssue === null ? null : { ...hostIssue, polls: hostDeniedPolls },
    workspaceRows: workspaceRows.length,
    agentsRows: agentsRows.length,
    reconciled: reconciledCount,
    polling,
    pollIntervalMs,
    rateWindowMs,
    rateMaxPosts,
    globalCap
  })

  return { start, stop, pollNow, observeAgentEvent, clearSeen, emit, snapshot, stats }
}

/**
 * @typedef {Object} Observer
 * @property {() => void} start
 * @property {() => void} stop
 * @property {() => Promise<{ ok: boolean, error?: unknown, emit?: { posted: boolean, revision: number } }>} pollNow
 * @property {(event: { taskId?: string|null, kind?: string, text?: string, state?: string, at?: string }) => { matched: boolean }} observeAgentEvent
 * @property {(taskId: string) => void} clearSeen 清除任务 unseen 标记（fleet.action markSeen）
 * @property {(options?: { force?: boolean }) => Promise<{ posted: boolean, revision: number, bytes: number, truncated: boolean, dropped?: boolean, skipped?: 'unchanged', error?: unknown }>} emit
 * @property {() => Promise<{ revision: number, tasks: TaskView[], projects: FleetSnapshot['projects'], globalCap: number }>} snapshot
 * @property {() => { revision: number, posted: number, dropped: number, truncatedLast: boolean,
 *   needsResend: boolean, eventsReceived: number, lastPollAt: number|null, lastError: unknown,
 *   hostIssue: { code: string, message: string, since: string, polls: number }|null,
 *   workspaceRows: number, agentsRows: number, reconciled: number, polling: boolean, pollIntervalMs: number,
 *   rateWindowMs: number, rateMaxPosts: number, globalCap: number }} stats
 */

/** @typedef {import('../../shared/fleet-protocol.mjs').TaskView} TaskView */
/** @typedef {import('../../shared/fleet-protocol.mjs').FleetSnapshot} FleetSnapshot */
/** @typedef {import('../../shared/fleet-store-contract.mjs').TaskRow} TaskRow */
/**
 * @typedef {Object} FleetStoreLike
 * observer 依赖的 Store 契约子集（shared/fleet-store-contract.mjs）。
 * 注：worker/store v2 的 TaskRow 还带 worktreePath / prUrl / diffStat 扩展列（契约文件未列），
 * observer 只读不改：worktreePath/base 供 diffStat 计算，prUrl/diffStat 投影到 TaskView.review。
 * @property {(filter?: { projectId?: string, status?: string|string[] }) => Promise<TaskRow[]>} listTasks
 * @property {(taskId: string) => Promise<{ turns: number|null, tokens: number|null }|null>} [getUsage]
 * @property {(taskId: string) => Promise<Array<{ id: number, taskId: string, kind: string, payload: object|null, at: string }>>} [listEvents]
 * @property {(projectId?: string) => Promise<{ active: number }>} [countActive] 契约口径：含 queued 的活跃数
 * @property {(() => Promise<Array<{ projectId: string, holders: Array<{ taskId: string, status: string }>,
 *   blockedCount: number, oldestQueuedAt: string|null }>>)} [listSlotOccupancy] 契约外只读扩展：占槽明细
 * @property {(kind: string, detail: object) => Promise<void>} [appendAudit]
 */
