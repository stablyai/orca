/**
 * RunnerPort 实现（worker/scheduler/runner-contract.mjs 的实现者就是 host 桥——见其文件头）：
 * 用 createOrcaHost 的窄接口把任务接到 orca 的 TUI agent 底座（设计 §3.4 底座 A）：
 * - launch：`workspace.create { projectId, name, baseBranch, agent, prompt, open:false }` ——
 *   建分支 + worktree（分支名随 name），setup 跑完后在该 workspace 启动 agent 并发首条 prompt。
 *   首条 prompt 受宿主 **≤4096 字符**的硬上限约束（D58，HOST_WORKSPACE_PROMPT_MAX）：长度预算算在
 *   收尾指令之后，越界走 planWorkspacePromptDispatch 的阶梯降级，裁到不可用即拒派（不发出去送死）。
 *   workspace.create 的 result schema 只有 `{ workspaceId, terminalId? }`
 *   （plugin-host-api-workspace-create.ts:53-60），不带分支/路径；因此 launch 随后用
 *   `workspace.list {}` 按 workspaceId 回查该行（plugin-host-api-workspace-methods.ts:59-78：
 *   name / path / branch，另带 head = worktree 当前 commit，真机已核），把真实的 branch、worktreeName、
 *   worktreePath（worktree 绝对路径）、head（fork 点**观测值**）附在返回值上——
 *   调度器负责落库（fleet-scheduler.mjs launchClaimed → store.setTaskWorktree +
 *   'launched' 事件 payload）。回查失败/行不存在时如实省略字段，不让 launch 失败（尽力而为）。
 *   **D69：head 不再是基线来源。** 调用方没给 base 时，基线由 forkBaseParam/resolveProjectMainline
 *   在 workspace.create **之前**从本项目 repo 的 git 读数解析（主工作树的 HEAD/分支），并显式作为
 *   baseBranch 传给宿主；head 只留作 diff 起点与对照（不一致时调度器标 baseMismatch + 审计）。
 *   原先「拿观测 head 当基线」的做法（PRD 决议 22b）在真机 T-114…T-117 把上游快照 661efe8b
 *   写进了 tasks.base——宿主默认基线不等于本项目主线，这是 D69 的根因。
 *   注意 worktree 名会被 orca 改写：同名冲突时目录加 `-N` 后缀（plugin-host-workspace-create-bindings.ts
 *   madeFromName），超时自动续跑会再次 launch——所以每次 launch 都要回查，不能假设 name = 传入值。
 *   返回 `{ runId: workspaceId, paneKey: terminalId, branch?, worktreeName?, worktreePath?, head? }`；
 *   调度器把 { runId, paneKey, …meta } 写入任务时间线 'launched' 事件（fleet-scheduler.mjs 的 dispatch）。
 *   **D72：worktree 建好后 runner 还补一条依赖通道**（`worker/host/worktree-deps.mjs`）。git worktree
 *   只搬受版本控制的东西，`node_modules` 被 .gitignore 挡在门外 ⇒ 新树里没依赖，评审侧照 agent 报告
 *   复跑套件直接 MODULE_NOT_FOUND（真机 T-116）。T-113/T-117 能跑是 agent 自己建了 junction——
 *   「套件通过」这道闸门此前靠 agent 自觉而非插件能力。现在 win32 建 junction、POSIX 建 symlink，
 *   并且**探得到探针包才算 ready**；无论成功失败都落一条 `worktree.deps` 审计（带 taskId，
 *   fleet.why 读得到）。建链失败不把派发打成 launch_failed：agent 已经起来了，缺依赖要留的是证据。
 * - resume：从任务时间线最后一条 'launched' 事件取 workspaceId/paneKey/sessionId。底座 A（TUI）
 *   `agent.resume { workspaceId, agent, sessionId }`；带 `opts.answer` 时再往 paneKey
 *   `terminal.sendText`（F-206 答复续跑）。底座 B（无头）在同一 workspace 新开终端跑
 *   `qodercli --print … --resume=<sessionId> "<答复文本>"`（**等号形式**，见 HEADLESS_RESUME_FLAG
 *   的 D84 真机根因）——qodercli 的会话按项目路径落盘，同 worktree + 同 sessionId 即接回同一会话
 *   （F-206）。缺 sessionId 一律抛错，绝不静默新开会话。
 *   **D84：接上与否不能只靠「我发了旗标」。** 续跑轮之后观测到的 session_id 与传入的锚点不一致，
 *   就是 CLI 自己新开了一个会话——pollEvents/pollTaskEvents 落 `resume.session_lost` 审计并把该事件
 *   的 sessionId 摘掉（判据 judgeObservedSession），尸体会话因此永远不会被写成下一轮的续跑锚点。
 * - cancel：从时间线取 paneKey，`terminal.close { terminalId }`（只能关自己开的终端）。
 *
 * 项目 id 约定：store 的 TaskRow.projectId 直接当作 orca `project.list` 的项目 id 透传（M0 约定
 * fleet 项目 id 与 orca 项目 id 同名；不匹配时 host 会以 invalid_params 拒绝，如实上抛）。
 * agentKind 约定（M1）：'claude-code'（原操作台别名）映射为 orca TUI agent 'claude'
 * （orca 侧校验见 plugin-host-api-workspace-methods.ts:208-210 的 isTuiAgent，目录在
 * src/shared/agent-launch/catalog/tui-agent-config.ts）；'qoder' 与 'qoder-cn' 是 orca TUI
 * agent 目录的原生成员（tui-agent-config.ts:159-170，qodercli / qoderclicn），直接透传、
 * 不走任何别名映射；其余原样透传，由 orca 侧 schema 拒绝未知 agent。默认 'qoder'
 * （fleet.createTask 的默认智能体；store 行的 agentKind 恒非空，此默认只兜底脏数据）。
 *
 * 底座 B（无头 CLI，PRD F-203，2026-12-08 波次 2 接线）：agentKind 命中 HEADLESS_AGENT_KINDS
 * 时走无头路径——仍用 `workspace.create`（setup:'skip'、open:false、不带 agent/prompt）建 worktree
 * 隔离（plugin-host-workspace-create-bindings.ts:112-116：无 agent 时只建 worktree，返回仅
 * workspaceId），再用 `terminal.create { workspaceId, title, command }` 在该 workspace 的主机
 * shell 里跑无头 CLI（spec：plugin-host-api-workspace-methods.ts terminalCreateParams，
 * since 3 / capability terminal:send / worker-only）。返回与底座 A 同形（runId=workspaceId、
 * paneKey=terminalId），sessionId 恒 null（无头 CLI 的会话 id 要等 terminal JSONL 里出现
 * session_id 才有，见 pollEvents；'launched' 事件 payload 形状 { runId, paneKey, sessionId? }
 * 是与 main.mjs 的契约，不改变）。事件回流：`terminal.read` 轮询（无游标，orca 只给最新 N 行
 * 纯文本，plugin-host-api-workspace-methods.ts:191-205），本文件把「行 → stream-json 事件」的
 * 解析做成纯函数 parseHeadlessTerminalLines（容忍折行/截断/噪声行，按键去重），live 轮询由
 * pollEvents() 提供给调度器 tick 调（fleet-scheduler.mjs 的 ingest 步骤）；无真实 host 可验时
 * 只有解析纯函数有单测覆盖，live 路径实机待验证（M0 第 2 项缺口）。
 */

import { execFile as execFileCallback } from 'node:child_process'
import { promises as nodeFsPromises } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

// WP3.2 收尾指令的两个常量住在 shared/fleet-wrap-up.mjs——本插件模块图上出度为 0 的叶子。
// 钩子兜底与本文件的无头派发都从这一处取，拼出的才是同一份文本，幂等判据才不会被两份文案击穿。
import { FLEET_WRAP_UP_DIRECTIVE, FLEET_WRAP_UP_MARKER } from '../../shared/fleet-wrap-up.mjs'

import { defaultDirectGitPolicy } from './direct-git-policy.mjs'
import { lastLaunchedEvent, lastLaunchedIndex } from './launch-anchor.mjs'
import { BLANK_PROBE, decideSpinMtimeGrace, isJsonEventLine } from './spin-gate.mjs'
import {
  AGENT_SESSION_LIST_LIMIT,
  RUNNER_USAGE_UNSUPPORTED,
  TUI_USAGE_STATUSES,
  sumWorkspaceSessionTokens
} from './usage.mjs'
import { DEP_CHANNEL_AUDIT_KIND, ensureWorktreeDependencyChannel } from './worktree-deps.mjs'

/** 原操作台底座名 → orca TUI agent 名（plugin-host-api-workspace-methods.ts:208-210 校验目录）。 */
const AGENT_KIND_ALIASES = Object.freeze({ 'claude-code': 'claude' })

/**
 * 宿主侧没有 / 不认 `agent.listSessions`（旧宿主 host API <1.9，或 manifest 未声明
 * capability `history:read`）。带 code（usage.mjs 的 RUNNER_USAGE_UNSUPPORTED）让调度器把它
 * 和瞬态失败区分开：瞬态错误下轮重试，这种重试到永远也只是白跑，记一次 audit 就收手。
 */
export class RunnerUsageUnsupportedError extends Error {
  /** @param {string} reason */
  constructor(reason) {
    super(`runner.pollUsage: ${reason}`)
    this.name = 'RunnerUsageUnsupportedError'
    this.code = RUNNER_USAGE_UNSUPPORTED
  }
}

/**
 * 底座 B 无头 agentKind 集合（PRD F-203）。TUI kind（qoder / claude-code / qoder-cn）不受影响；
 * 创建侧白名单在 worker/host/task-actions.mjs 的 CREATE_AGENT_KINDS（已含 'qoder-cli'）。
 * 建无头任务必须显式传 agentKind:'qoder-cli'——缺省会落到 DEFAULT_CREATE_AGENT_KIND（'qoder'，TUI），
 * 那样 pollEvents 按设计不轮询、时间线不会有 headless_output/headless_result（archive §2.16）。
 */
export const HEADLESS_AGENT_KINDS = Object.freeze(['qoder-cli'])

/** 无头 kind → CLI 可执行名。'qoder-cli' 对应 orca TUI 目录里 qoder 的 detectCmd（tui-agent-config.ts:160）。 */
export const HEADLESS_AGENT_CLI = Object.freeze({ 'qoder-cli': 'qodercli' })

/**
 * 无头 CLI 的 print 模式旗标（`--print` 一次性执行 + `--output-format stream-json` 事件流）。
 * 真机实证 2026-12-09（qodercli 1.1.108 `--help`）：
 *   `Usage: qodercli [options] [command] [query...]`
 *   `-r, --resume [id]   Resume a previous session by identifier`
 *   `--max-turns` / `--output-format` / `--permission-mode` / `-m, --model <model>` 均在候选表里。
 * 原先「旗标来自 grok 旁证、实机待验证」的注记由这条读数替换；print 旗标本身按 claude 方言
 * （agent-permission-args.ts:57-58 的零操作数 `--print`）与真机 help 一致，无需再改。
 */
export const HEADLESS_PRINT_FLAGS = '--print --output-format stream-json'

/**
 * 无头续跑的会话旗标（D84 根因，真机 qodercli 1.1.108 `--help` 的 `-r, --resume [id]`）。
 * **必须等号形式**：`[id]` 是**可选值**旗标，commander 在这种旗标上从不吞下一个独立 token——
 * `--resume <id>` 的 `<id>` 落到 `[query...]` 这个变长位置参数里，`--resume` 自己变成 `true`，
 * 于是 CLI 既没接上原会话、又把会话 id 当成了首轮提示词。真机 T-126 的两条同 pane launched
 * （锚点 e3be3c5b → 观测 b05cc603、18 行日志、0 个 turn、0.4 秒 SessionEnd）就是这条算术的结果。
 * 等号形式在两种 shell 方言里都是**单个 token**，不依赖引用是否无损。
 */
export const HEADLESS_RESUME_FLAG = '--resume='

/** 会话 id 字符类与长度上限（见 isSafeHeadlessSessionId 的 WHY）。 */
export const HEADLESS_SESSION_ID_MAX_LENGTH = 128
const HEADLESS_SESSION_ID_SHAPE = /^[A-Za-z0-9][A-Za-z0-9._:@-]*$/

/**
 * 会话 id 的可下发形状（D84）：真机 qodercli 的 session_id 是 UUID（`[0-9a-f-]`），
 * 这里按「裸 token 安全」放宽到字母数字与 `.` `_` `:` `-` `@`，长度 ≤128，且不以 `-` 开头。
 * WHY 不再走 quoteHeadlessArg 而是收形状：值现在直接贴在 `--resume=` 后面，一个含空格/引号/
 * 分号的脏值会把一个 token 拆成多个 argv 片段（PowerShell 对 `--flag='v'` 这种「引号在词中间」
 * 的剥离本就不稳定），bypass_permissions 下等于把 argv 结构交给一条来自终端输出的数据。
 * 会话 id 没有合法写法落在白名单外，所以脏值直接 fail-loud（调度器据此回退 launch），
 * 与「缺 sessionId 就抛错」同一纪律——宁可不发，也不发一条形状没验证过的命令。
 * @param {unknown} value
 * @returns {boolean}
 */
export function isSafeHeadlessSessionId(value) {
  if (typeof value !== 'string') {return false}
  if (value === '' || value.length > HEADLESS_SESSION_ID_MAX_LENGTH) {return false}
  return HEADLESS_SESSION_ID_SHAPE.test(value)
}

/**
 * 拼进命令行的续跑旗标（不合规一律抛错，绝不静默省略 `--resume`）。
 * @param {unknown} resumeSessionId
 * @returns {string} `--resume=<id>`；空值返回 ''（首轮 launch 没有会话）
 */
export function headlessResumeArg(resumeSessionId) {
  if (typeof resumeSessionId !== 'string') {return ''}
  const id = resumeSessionId.trim()
  if (id === '') {return ''}
  if (!isSafeHeadlessSessionId(id)) {
    throw new Error(
      `runner: 无头续跑的 sessionId 形状不合口径（长度 ≤${HEADLESS_SESSION_ID_MAX_LENGTH}、首字符字母数字、只含 [A-Za-z0-9._:@-]），拒绝拼进交给 shell 的命令行：${JSON.stringify(id.slice(0, 64))}`
    )
  }
  return `${HEADLESS_RESUME_FLAG}${id}`
}

/**
 * 无头 run 的权限模式（真机实证 2026-12-08，qodercli 1.1.107 = `%USERPROFILE%\.qoder\bin\qodercli\
 * qodercli.exe`）。`--help` 列出 `--permission-mode <mode>`，非法值报错回显完整候选：
 *   default / plan / auto / bypass_permissions / accept_edits / dont_ask
 * 逐档实测（临时 git 仓库 + `--print --output-format stream-json`）：
 * - `accept_edits`：Write 建文件成功，但 `Bash(git commit)` 仍被拒——
 *   "this session has no approval surface … denied automatically"。M2「各自分支有提交」过不了。
 * - `dont_ask`：源码串里是 mode.dont_ask.**deny**（需要审批即拒），同样不放开 shell。
 * 故默认取 `bypass_permissions`（help：Bypass all permission checks；等价 `--dangerously-skip-permissions`，
 * 但走 permission-mode 词汇表，便于按任务降档）。风险由隔离前提兜住：无头 run 只在 fleet 自建
 * worktree 里跑、不 push、secrets 不进 argv。需要更严时按任务传 permissionMode:'accept_edits' 降档。
 */
export const HEADLESS_PERMISSION_MODE_DEFAULT = 'bypass_permissions'

/**
 * 允许的权限模式白名单（真机 help 候选原样）。
 * WHY 白名单：permissionMode 若要支持按任务透传，它会被拼进交给宿主 shell 的一行命令，
 * 自由字符串 = 注入面。只接受 CLI 认得的枚举字面量，其余回落默认值。
 */
export const HEADLESS_PERMISSION_MODES = Object.freeze([
  'default',
  'plan',
  'auto',
  'bypass_permissions',
  'accept_edits',
  'dont_ask'
])

/** 权限旗标组装（与 HEADLESS_PRINT_FLAGS 分开，便于单点降档与断言）。 */
export function headlessPermissionFlags(permissionMode) {
  const mode =
    typeof permissionMode === 'string' && HEADLESS_PERMISSION_MODES.includes(permissionMode)
      ? permissionMode
      : HEADLESS_PERMISSION_MODE_DEFAULT
  return `--permission-mode ${mode}`
}

/**
 * 任务未显式给 maxTurns 时，无头派发默认下发的回合上限（D17）。
 * 来源（真机证据）：T-56 的派发从不设 maxTurns，于是落到 qodercli 默认 80 回合；agent 跑 539 秒后
 * 被宿主以 `error_max_turns` 终止（terminal 原文 `num_turns:80, is_error:true`），改动留在 worktree
 * 未提交，插件还把它当正常完成收口（docs/live-completeness-audit.md §21.2）。200 给多步改造留足
 * 回合，同时保持有限护栏——不设上限等于把「回合耗尽」这颗雷原样留给下一次真机。
 */
export const DEFAULT_HEADLESS_MAX_TURNS = 200

/**
 * 无头派发的默认模型档位（真机实证：`qodercli --list-models` 档位有 Auto / Efficient，
 * Efficient 即经济档）。用户明确要求「CLI 都配成经济模型」，所以所有无头命令默认带
 * `-m Efficient`。模型值由运行期开关覆盖（worker/main.mjs 的 resolveHeadlessModelDecision，
 * 下发前还要过本文件的 headlessModelArg 形态约束）。
 */
export const DEFAULT_HEADLESS_MODEL = 'Efficient'

/**
 * 模型档位的合法形态（D33，D35 收紧）：字母数字加点、下划线、连字符、冒号、斜杠
 * （够覆盖 `Efficient` / `Qwen4-Max` / `qwen3:32b` / `vendor/model` 这类写法），
 * 且**不得以 `-` 开头**（见 isSafeHeadlessModel）。
 * WHY 形态约束而不是引用转义：模型值经 `FLEET_CONSOLE_HEADLESS_MODEL` 从进程环境流进来，
 * 而整行命令是交给宿主 shell 执行的、还带 bypass_permissions。含空格/分号/引号/反引号的值会
 * 改变 argv 结构（多出一个可执行片段），合法模型名本来就不该有这些字符——早失败比晚引用好排查。
 * 与 D27b 的 `quoteHeadlessArg` 同一套防御思路，只是这条通道有明确的字面量形状可用。
 *
 * WHY 保留 `.` `/` `:`（D35 复核，不改字符类）：`../evil` 这类含点斜杠的值仍然是**单个不含空格的
 * token**，最坏只让 CLI 报「未知模型」，改不动 argv 结构；而具名模型与带命名空间的 id
 * （`Qwen4-Max`、`vendor/model.v1`、`qwen3:32b`）都依赖这三个字符，去掉就挡住真实档位。
 */
const HEADLESS_MODEL_SHAPE = /^[A-Za-z0-9._:/-]+$/

/** 长度上限（D35）：模型 id 没有 64 字符以上的写法，超界只会把命令行推向宿主的 4096 上限。 */
export const HEADLESS_MODEL_MAX_LENGTH = 64

/**
 * `-m` 的裸 token 是否可下发。
 *
 * WHY 单独拦打头的 `-`（D35，补 D33 的漏）：拼法是 ` -m ${model}`，以 `-` 开头的值（如
 * `--output-format=json`）过得了字符类，却会被 CLI 认成**新旗标**——它吃掉 `-m` 的参数位、
 * 把自身当选项塞进命令行，等于「环境变量改变 argv 结构」，正是 D33 要堵的那一类。
 * `-` 在**中间**是合法模型名字符（`DeepSeek-Flash`、`Qwen4-Max`），所以只禁打头，不删字符类。
 * @param {unknown} value @returns {boolean} 是否可作为 `-m` 的裸 token 下发
 */
export function isSafeHeadlessModel(value) {
  if (typeof value !== 'string') {return false}
  if (value === '' || value.length > HEADLESS_MODEL_MAX_LENGTH) {return false}
  if (value.startsWith('-')) {return false}
  return HEADLESS_MODEL_SHAPE.test(value)
}

/**
 * 命令行实际下发的模型值（缺省与脏值都回落 `DEFAULT_HEADLESS_MODEL`）。
 * 派发审计的 `model` 字段必须取自这里——它是「真的拼进命令行那个值」的单点。
 * @param {unknown} model
 * @returns {string}
 */
export function headlessModelArg(model) {
  return isSafeHeadlessModel(model) ? model : DEFAULT_HEADLESS_MODEL
}

/**
 * 解析一次无头派发实际下发的回合上限与来源（命令组装与派发审计共用同一口径）。
 * - 显式正数：原样透传（source 'explicit'）。
 * - 显式 0 / 负数：沿用既有判据——不带 --max-turns（maxTurns=null, source 'explicit'）。
 * - null / undefined / 非有限数（NaN / Infinity）：补默认上限（source 'default'）。
 * @param {unknown} maxTurns
 * @returns {{ maxTurns: number|null, source: 'explicit'|'default' }}
 */
export function resolveHeadlessMaxTurns(maxTurns) {
  if (Number.isFinite(maxTurns)) {
    return /** @type {number} */ (maxTurns) > 0
      ? { maxTurns: /** @type {number} */ (maxTurns), source: 'explicit' }
      : { maxTurns: null, source: 'explicit' }
  }
  return { maxTurns: DEFAULT_HEADLESS_MAX_TURNS, source: 'default' }
}

/**
 * pollEvents 每次 terminal.read 拉的行数上限（host 上限 2000，plugin-host-api-workspace-methods.ts:192）。
 * 800 是有真机收口证据的取值（T-18~T-21 四次 headless_result）。曾按「result 行被挤出读窗」的假设
 * 放大到 2000（archive §2.15 补记），该假设已被证伪：当时挂起的 T-22/T-23 是 TUI kind（qoder），
 * pollEvents 按设计不轮询它们，零输出与读窗无关（archive §2.16）。无证据支撑的放大只多读旧行，故回退。
 */
export const HEADLESS_READ_MAX_LINES = 800

/** 折行重组缓冲上限（行数）：超过即丢弃（防 terminal 噪声把缓冲无限撑大）。 */
export const HEADLESS_MAX_PENDING_LINES = 256

/**
 * 去重记忆的容量上限（D83）。语义是「**一轮之内**记得多少键」，不是滚动窗口——
 * 记忆按 run（= 一个 terminal/paneKey）建，run 结束随状态表一起丢弃（见 createOrcaRunner 的
 * pollStateFor）。不变式 `>= HEADLESS_READ_MAX_LINES` 由单测钉死：键被逐出而读窗还把它读回来，
 * 同一件事就第二次入账（真机 659/8778 = 7.51% 重复行的第一根因）。
 *
 * WHY 不是「把 512 调到 800 就完事」：读窗只有 800 行，而一轮长任务累计的事件数远超 800，
 * 任何固定上限迟早触顶；worker 重启更是把内存清零。所以这一层只是**省掉的重复**，
 * 正确性由写入侧的 (task_id, kind, dedup_key) 唯一索引兜住（fleet-store v6 +
 * fleet-scheduler 的 headlessDedupKey）——键被逐出或内存重建都只是少省一次，不多记一笔。
 */
export const HEADLESS_DEDUPE_WINDOW = 8192

/** 时间线里 headless 事件 text 的截断长度（对齐 observer 的 EVENT_VIEW_TEXT_MAX 口径，≤512）。 */
export const HEADLESS_EVENT_TEXT_MAX = 512

/**
 * 无头命令是否该由本 runner 接管（F-203 路由开关）。
 * @param {string|null|undefined} agentKind
 * @returns {boolean}
 */
export function isHeadlessAgentKind(agentKind) {
  return typeof agentKind === 'string' && HEADLESS_AGENT_KINDS.includes(agentKind)
}

/**
 * 宿主 shell 方言（D22，真机 T-66）：无头命令是**一行文本**交给 workspace 的主机 shell 执行，
 * 而该 shell 的引用规则随平台不同。默认按 process.platform 选：Windows → powershell，其余 → posix。
 * 方言可显式注入（单测用），免得断言随运行平台漂移。
 * @param {string} [platform] @returns {'powershell'|'posix'}
 */
export function detectShellDialect(platform = process.platform) {
  return platform === 'win32' ? 'powershell' : 'posix'
}

/**
 * 单参数 shell 引号包装（D22 重写）。
 *
 * 真机 T-66 事故：旧实现一律按 POSIX 惯例（反斜杠翻倍、`\"` 转义）输出双引号串；但 Windows 宿主
 * shell 是 PowerShell，反斜杠不是转义符，提示词里每个双引号都会提前闭合字符串，PowerShell 再把
 * 拼好的参数交给原生 qodercli 时按空格重排（1681 字提示词被切成 108 段），`--hard` 片段被当选项，
 * qodercli 报 unknown option 后立即退出、agent 从未启动。
 *
 * 两种方言都要求「单参数逐字送达」：
 * - posix（bash/sh）：双引号内转义 \\ " ` $（这四类在双引号里有特殊含义），单引号无需转义。
 * - powershell：用**单引号**（逐字字符串），内部唯一需要转义的是单引号本身（写成两个 `''`）；
 *   双引号/反斜杠/反引号/美元符在单引号里全部原样保留。
 * 换行一律折叠成空格（command 是要塞进 shell 的一行，字面换行会截断命令）。
 * @param {string} raw
 * @param {'powershell'|'posix'} [dialect] 缺省按 detectShellDialect()
 * @returns {string}
 */
export function quoteHeadlessArg(raw, dialect = detectShellDialect()) {
  const oneLine = String(raw).replace(/\r\n?|\n/g, ' ')
  if (dialect === 'powershell') {
    // PowerShell 单引号 = 逐字字符串，' → '' 是唯一转义。
    return `'${oneLine.replace(/'/g, "''")}'`
  }
  // POSIX 双引号：\ " ` $ 需转义（反斜杠必须最先/一次性处理，用单趟字符类避免二次转义）。
  return `"${oneLine.replace(/[\\"`$]/g, (ch) => `\\${ch}`)}"`
}

/**
 * WP3.2 收尾指令的尺寸护栏上限（UTF-16 长度）：镜像 `fleet-hooks.mjs` 里未导出的
 * `FLEET_PROMPT_MAX_BYTES = 32 * 1024`——宿主对提示词有长度上限，逼近上限就别追加，否则整次启动被拒。
 * 两处数值必须同口径，改一边就要改另一边。
 * D31：这个上限只约束「正文真的会进命令行」的路径（hooks 兜底、TUI 的 workspace.create prompt、
 * 无头内联兜底）。无头正常派发走 D22c 文件通道，由调用方显式关掉护栏（`sizeGuard:false`）。
 * D58：32KiB 是**追加与否**的软护栏，不是宿主接受线——TUI 那条路的 prompt 字段真实上限是 4096
 * （HOST_WORKSPACE_PROMPT_MAX），所以本函数放行不等于发得出去，调用方还要过
 * planWorkspacePromptDispatch 的量完收尾指令之后的那道闸。
 */
export const WRAP_UP_PROMPT_MAX_LENGTH = 32 * 1024

/**
 * WP3.2 收尾指令的「发送时刻注入」纯函数（真机 T-37 教训：插件走 workspace.create / terminal.create
 * 派发，宿主把它算作插件代人工送字，**不走** `agent.prompt.before` 钩子，于是钩子那条注入通道对
 * fleet 自己的派发路径根本不送——agent 干完活不提交，F-401/F-402 的交付链断在第一步）。
 * 所以两个底座都在插件自己组 prompt 的地方拼一次，钩子只留作宿主自发 launch/orchestration 的兜底。
 *
 * 四条纪律：
 * 1. **只改送出去的文本，绝不回写 `tasks.prompt`**：看板、`fleet.why`、审计要一直显示用户原始提示词。
 *    本函数是纯函数（返回新串），调用方负责把结果放进派发用的**浅拷贝**（`{ ...task, prompt }`），
 *    不许原地改任务行——store 的行对象可能是同一引用，改了就污染库。
 * 2. **幂等**：文本里已有 `FLEET_WRAP_UP_MARKER` 就原样返回。调度器与 runner 两处都会调（不同底座、
 *    不同入口），加上钩子兜底，同一条派发最多被拼一次。
 * 3. **尺寸护栏**：与钩子同口径（`fleet-hooks.mjs` 的 `FLEET_PROMPT_MAX_BYTES`，宿主对提示词有长度
 *    上限，逼近就整条启动被拒）。超限**原样发送、绝不静默截断**，由调用方留一行
 *    `prompt.wrap_up_skipped {reason:'size'}` 审计。注意 `terminal.sendText` 另有 4096 字符的宿主
 *    契约上限（见 orca-host.mjs 文件表），`terminal.create` 的 command 同样受 4096 限制——
 *    无头底座的最终命令行还要过 planHeadlessDispatchPrompt 的降级（D15）。
 * 4. **护栏只在正文真的会进命令行时才成立**（D31）：D22c 之后无头派发把正文写进提示词文件，
 *    命令行只剩指针 + `--attachment`，宿主两个上限都碰不到。这条路上调用方传
 *    `{ sizeGuard: false }` 关掉护栏，长简报照样带收尾指令。缺省 `sizeGuard: true` 保持旧语义
 *    （hooks 兜底、TUI 底座、内联兜底路径）。
 *
 * @param {string|null|undefined} prompt 库里/派发用的原始提示词
 * @param {{ sizeGuard?: boolean }} [options] `sizeGuard:false` = 正文不经命令行，放开尺寸护栏
 * @returns {{ text: string, action: 'inject'|'none', reason: 'ok'|'empty'|'already'|'size' }}
 *   `action:'inject'` 表示 text 已带收尾指令；`'none'` 表示原样返回，`reason` 说明为什么。
 */
export function applyFleetWrapUp(prompt, { sizeGuard = true } = {}) {
  const raw = typeof prompt === 'string' ? prompt : ''
  if (raw === '') {return { text: raw, action: 'none', reason: 'empty' }}
  if (raw.includes(FLEET_WRAP_UP_MARKER)) {return { text: raw, action: 'none', reason: 'already' }}
  // 按 UTF-16 长度而非字节量，与 fleet-hooks 同一口径，否则「派发不拼、钩子又拼一遍」错位。
  if (sizeGuard && raw.length + FLEET_WRAP_UP_DIRECTIVE.length > WRAP_UP_PROMPT_MAX_LENGTH) {
    return { text: raw, action: 'none', reason: 'size' }
  }
  return { text: raw + FLEET_WRAP_UP_DIRECTIVE, action: 'inject', reason: 'ok' }
}

/**
 * D22c：提示词走文件通道后命令行里的投递旗标。qodercli 1.1.107 `--help` 实证存在
 * （`--attachment <file>`：Attach files to the initial prompt），无头 print 同样生效。
 */
export const DISPATCH_PROMPT_ATTACHMENT_FLAG = '--attachment'

/** 提示词文件所在目录名（系统临时目录下，避开 worktree，免得污染变更概要与 diff 统计）。 */
export const FLEET_DISPATCH_DIR_NAME = 'fleet-dispatch'

/**
 * Windows 的 os.tmpdir() 带反斜杠；命令行里的路径必须正斜杠。
 * 正斜杠只消除「反斜杠被 shell 当转义符」这一层；路径仍可能带空格（用户名含空格），
 * 所以旗标值/指针在 buildHeadlessCommand 里仍要按方言引用（D27b），不能当裸 token。
 */
function toForwardSlashes(path) {
  return String(path).replace(/\\/g, '/')
}

/**
 * 任务提示词文件的绝对路径（正斜杠）：`<os.tmpdir>/fleet-dispatch/<taskId>.prompt.txt`。
 * 任务号只保留 [A-Za-z0-9._-]（防路径穿越/空格），其余字符折成 `_`。
 * @param {string} taskId @param {string} [tempRoot] 仅单测注入；缺省 os.tmpdir()
 * @returns {string}
 */
export function fleetDispatchPromptPath(taskId, tempRoot = tmpdir()) {
  const safeId = toForwardSlashes(taskId ?? '').replace(/[^A-Za-z0-9._-]/g, '_') || 'task'
  return `${toForwardSlashes(tempRoot).replace(/\/+$/, '')}/${FLEET_DISPATCH_DIR_NAME}/${safeId}.prompt.txt`
}

/**
 * D22c 指针文本：命令行只送这段（外加 --attachment 路径），不再送提示词正文。
 * 约束：不含双引号、不含反斜杠（路径已正斜杠化），语义 = 先用 Read 读文件，内容即任务说明。
 * @param {string} promptFile
 * @returns {string}
 */
export function dispatchPointerText(promptFile) {
  return `请先用 Read 工具完整读取文件 ${promptFile}，文件内容就是你的任务说明，严格照做。`
}

/**
 * 把最终提示词写入任务专属文件（UTF-8；fs.writeFile 内部 open/write/close，写完即关）。
 * 目录不存在时递归创建。写失败会抛错，由调用方决定是否退回内联引用（D22c 兜底）。
 * @param {string} filePath 正斜杠绝对路径
 * @param {string} text 最终提示词（含收尾指令）
 * @param {{ fs?: { mkdir: Function, writeFile: Function } }} [opts] 仅单测注入
 * @returns {Promise<void>}
 */
export async function writeDispatchPromptFile(filePath, text, { fs = nodeFsPromises } = {}) {
  const slash = filePath.lastIndexOf('/')
  if (slash > 0) {await fs.mkdir(filePath.slice(0, slash), { recursive: true })}
  await fs.writeFile(filePath, text, { encoding: 'utf8' })
}

/**
 * 尽力删除任务提示词文件：不存在/删除失败一律吞掉并返回 false（终态收口绝不能因清理失败而中断）。
 * @param {string} filePath
 * @param {{ fs?: { unlink: Function } }} [opts]
 * @returns {Promise<boolean>}
 */
export async function removeDispatchPromptFile(filePath, { fs = nodeFsPromises } = {}) {
  try {
    await fs.unlink(filePath)
    return true
  } catch {
    return false
  }
}

/**
 * 组装无头 CLI 命令行（F-203/F-302/F-206）：
 * `<cli> ${HEADLESS_PRINT_FLAGS} --permission-mode M -m <model>[ --max-turns N][ --resume=<S>][ --attachment "F"] -- "<query>"`。
 * model 缺省 DEFAULT_HEADLESS_MODEL（Efficient 经济档），可由调度器经 task.model 覆盖（运行期开关
 * 在 worker/main.mjs 的 resolveHeadlessModelDecision）。D33：值来自环境变量，不再是纯受控字面量，
 * 故先过 headlessModelArg 的形态约束（只允许字母数字与 . _ - : /，且不以 - 开头），不合口径一律回落默认——
 * 自由字符串当裸 token 拼进交给 shell 的一行命令 = 注入面（bypass_permissions 下尤其）。
 * 合法值仍按裸 token 拼入，PowerShell 与 POSIX 两种方言下 token 序列一致。
 * CLI 侧的模型名有效性仍由 CLI 自己校验（候选清单随版本变，本层写死白名单反而会挡新版本）。
 * maxTurns 显式正数时原样透传；未给（null/undefined/非有限数）补 DEFAULT_HEADLESS_MAX_TURNS（D17），
 * 显式 0/负数沿用既有判据不带旗标（语义不变，TaskRow.maxTurns，F-302 无头路径的护栏入口；TUI 路径走
 * hooks 计数）。
 * permissionMode 走 headlessPermissionFlags 的白名单（缺省 bypass_permissions），否则无头 run
 * 落在「无审批通道即自动拒绝」的默认档，Write/Bash 全被拒 → M2「各自分支有提交」无法满足。
 * resumeSessionId 仅续跑（F-206）传入：值来自 launched 事件里 CLI 自己吐出的 session_id，
 * 以 D84 的等号形式裸拼（形状不合 headlessResumeArg 的口径直接抛错——静默省略 --resume
 * 等于把「接回同一会话」这条验收语义换成一次新会话）。
 *
 * D22：prompt 之前的 `--` 是终止符——qodercli 的 query 是变参，`--` 之后的片段不再被当选项解析。
 * 这是引用失效时的第二道保险：即便 prompt 被 shell 拆碎，`--hard` 之类也不会被误认成旗标。
 * shellDialect 缺省按 detectShellDialect()（Windows → powershell）；可经 task.shellDialect 注入（单测）。
 *
 * D22c：task.promptFile（调度器写好提示词文件后传入）存在时不再拼提示词正文——query 换成
 * 一段无引号/无反斜杠的指针文本，并加 `--attachment <路径>` 作为第二条投递通道；正文永远不进命令行。
 * promptFile 缺省则维持内联引用（文件写入失败时的兜底路径）。
 * @param {{ agentKind?: string|null, prompt?: string|null, promptFile?: string|null, maxTurns?: number|null,
 *   permissionMode?: string|null, model?: string|null, resumeSessionId?: string|null, cli?: string,
 *   shellDialect?: 'powershell'|'posix' }} task
 * @returns {string}
 */
export function buildHeadlessCommand(task) {
  const prompt = typeof task?.prompt === 'string' ? task.prompt : ''
  const promptFile = typeof task?.promptFile === 'string' ? task.promptFile.trim() : ''
  if (promptFile === '' && prompt.trim() === '') {
    throw new Error('runner.launch(headless): 无头底座需要任务 prompt（无 TUI 首条消息通道）')
  }
  const cli = task?.cli ?? HEADLESS_AGENT_CLI[task?.agentKind ?? ''] ?? 'qodercli'
  const dialect = task?.shellDialect ?? detectShellDialect()
  const model = headlessModelArg(task?.model)
  const modelArg = ` -m ${model}`
  const resolvedMaxTurns = resolveHeadlessMaxTurns(task?.maxTurns)
  const maxTurnsArg =
    resolvedMaxTurns.maxTurns === null ? '' : ` --max-turns ${resolvedMaxTurns.maxTurns}`
  const resumeId = typeof task?.resumeSessionId === 'string' ? task.resumeSessionId.trim() : ''
  // D84：等号形式 + 裸 token（形状由 headlessResumeArg 收口，脏值抛错，见 HEADLESS_RESUME_FLAG 的根因）。
  const resumeArg = resumeId === '' ? '' : ` ${headlessResumeArg(resumeId)}`
  const permissionArg = headlessPermissionFlags(task?.permissionMode)
  // 文件通道：旗标值走与 prompt 同一套引用纪律（D27b）。路径来自 os.tmpdir()，Windows 用户名
  // 可能含空格（如 C:/Users/First Last/...），当裸 token 会把一个路径拆成两个 argv、--attachment
  // 只拿到前半截，多出来的片段还会混进指针参数。quoteHeadlessArg 保证值始终是一个整体 token。
  const fileArg =
    promptFile !== ''
      ? ` ${DISPATCH_PROMPT_ATTACHMENT_FLAG} ${quoteHeadlessArg(promptFile, dialect)}`
      : ''
  const query = quoteHeadlessArg(
    promptFile !== '' ? dispatchPointerText(promptFile) : prompt,
    dialect
  )
  return `${cli} ${HEADLESS_PRINT_FLAGS} ${permissionArg}${modelArg}${maxTurnsArg}${resumeArg}${fileArg} -- ${query}`
}

/**
 * 宿主 `terminal.create` 的 command 字符上限（不是字节数）。
 * 来源：宿主拒绝原文 `invalid_params: command: Too big: expected string to have <=4096 characters`
 * （D15 / T-54，docs/live-completeness-audit.md §17.4）；与 `terminal.sendText` 的 text 1..4096 同口径。
 * 不留安全余量：宿主按 UTF-16 code unit 数（`String.prototype.length`）判 ≤4096；多留只会白牺牲提示词。
 */
export const HOST_TERMINAL_COMMAND_MAX = 4096

/**
 * 宿主 `workspace.create` 的 prompt 字符上限（UTF-16 长度，不是字节数）——底座 A（TUI 首条消息）
 * 的那道闸。来源：宿主拒绝原文
 * `invalid_params: prompt: Too big: expected string to have <=4096 characters`
 * （D58 / 真机波 11 §44，`agentKind:'qoder'` 当场 launch_failed），代码出处
 * `src/shared/plugins/workers/plugin-host-api-workspace-create.ts:41` 的
 * `prompt: z.string().min(1).max(PLUGIN_HOST_TEXT_MAX_LENGTH)`（常量 = 4096，UTF-16 code unit）。
 * `.min(1)` 同时解释了「空 prompt 要整个省略这个键」的既有写法——送空串一样会被拒。
 *
 * **与 `HOST_TERMINAL_COMMAND_MAX` 的 4096 只是数值巧合、性质不同**，所以分开定义、绝不合并成一个常量：
 * - 那条量的是 `terminal.create` 的 **command 整行**（CLI 前缀 + 旗标 + 引号 + 正文），归 shell argv；
 * - 这条量的是 `workspace.create` 的 **prompt 字段**（没有 argv 组装，正文即全部预算）。
 * 两个上限在宿主侧目前共用 `PLUGIN_HOST_TEXT_MAX_LENGTH`，但作用在**不同字段、不同预算构成**上：
 * 一条要装下整行命令（前缀 + 旗标 + 引号），一条只装正文。合并成本地一个常量，会让下一次真机越界
 * 只体现为「另一条路也突然变短」，取证时对不上任何原文；宿主哪天把两者拆开，我们也是先知道的那个。
 */
export const HOST_WORKSPACE_PROMPT_MAX = 4096

/** 组装命令；prompt 为空/纯空白时 buildHeadlessCommand 会抛错，这里折成 null 交给调用方降级。 */
function tryBuildHeadlessCommand(task, prompt) {
  try {
    return buildHeadlessCommand({ ...task, prompt })
  } catch {
    return null
  }
}

/**
 * 去掉末尾恰好一份收尾指令（命令超限时第一档降级用）；没有则原样返回。
 * @param {string|null|undefined} text
 * @returns {string}
 */
function stripFleetWrapUp(text) {
  const raw = typeof text === 'string' ? text : ''
  return raw.endsWith(FLEET_WRAP_UP_DIRECTIVE)
    ? raw.slice(0, raw.length - FLEET_WRAP_UP_DIRECTIVE.length)
    : raw
}

/**
 * 求「保留前缀」下最长的、命令行 ≤ 上限的 prompt（第二档降级）。
 * command 长度随前缀单调不减（转义逐字符展开、换行折叠也不回涨），故可二分。
 * @returns {{ prompt: string, command: string|null }}
 */
function truncatePromptForCommand(task, prompt) {
  // buildHeadlessCommand 拒绝空/纯空白 prompt：含首个非空白字符的最短前缀才可能组装成功。
  const firstContent = prompt.search(/\S/)
  if (firstContent === -1) {return { prompt: '', command: null }}
  const fits = (length) => {
    const command = tryBuildHeadlessCommand(task, prompt.slice(0, length))
    return command !== null && command.length <= HOST_TERMINAL_COMMAND_MAX ? command : null
  }
  const minLength = firstContent + 1
  if (fits(minLength) === null) {return { prompt: '', command: null }}
  let lo = minLength
  let hi = prompt.length
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (fits(mid) !== null) {lo = mid}
    else {hi = mid - 1}
  }
  const fitted = prompt.slice(0, lo)
  return { prompt: fitted, command: tryBuildHeadlessCommand(task, fitted) }
}

/**
 * 无头派发的 prompt/command 规划（纯函数；调度器与 runner 共用同一口径，D15）。
 * 降级顺序（只改发送时刻的拷贝，绝不回写任务行）：
 * 1. 原样（含收尾指令）；
 * 2. 命令超 4096 且带收尾指令 → 去掉收尾指令；
 * 3. 仍超限 → 裁剪到最长的可装进上限的前缀，并给出被裁剪的字符数。
 * @param {{ prompt?: string|null } & Record<string, any>} task
 * @returns {{ prompt: string, command: string|null, reason: 'ok'|'already'|'size'|'command_limit'|'command_truncated'|'empty', removedWrapUp: boolean, truncatedChars: number, commandLength: number }}
 */
export function planHeadlessDispatchPrompt(task) {
  const raw = typeof task?.prompt === 'string' ? task.prompt : ''
  if (raw === '') {
    return {
      prompt: raw,
      command: null,
      reason: 'empty',
      removedWrapUp: false,
      truncatedChars: 0,
      commandLength: 0
    }
  }
  const wrap = applyFleetWrapUp(raw)
  const direct = tryBuildHeadlessCommand(task, wrap.text)
  if (direct !== null && direct.length <= HOST_TERMINAL_COMMAND_MAX) {
    return {
      prompt: wrap.text,
      command: direct,
      reason: wrap.action === 'inject' ? 'ok' : wrap.reason,
      removedWrapUp: false,
      truncatedChars: 0,
      commandLength: direct.length
    }
  }
  const stripped = stripFleetWrapUp(wrap.text)
  if (stripped !== wrap.text) {
    const withoutWrapUp = tryBuildHeadlessCommand(task, stripped)
    if (withoutWrapUp !== null && withoutWrapUp.length <= HOST_TERMINAL_COMMAND_MAX) {
      return {
        prompt: stripped,
        command: withoutWrapUp,
        reason: 'command_limit',
        removedWrapUp: true,
        truncatedChars: 0,
        commandLength: withoutWrapUp.length
      }
    }
  }
  const fitted = truncatePromptForCommand(task, stripped)
  return {
    prompt: fitted.prompt,
    command: fitted.command,
    reason: 'command_truncated',
    removedWrapUp: false,
    truncatedChars: stripped.length - fitted.prompt.length,
    commandLength: fitted.command?.length ?? 0
  }
}

/**
 * 阶梯下限比例（D58）：截断后必须至少保留正文的这个份额，否则宁可拒派。
 * 上限 4096 + 下限 0.5 ⇒ 可裁区间是正文 ≤ 8192；再长就等于把任务的头一半扔掉，
 * agent 只能靠猜补需求——比 fail-fast 更坏（§44.3：这类 launch_failed 没有分支、没有工作树，
 * 抢救 D46 与 resume 都不适用，只能重建任务，所以护栏必须**发前拦住**而不是发后补救）。
 */
export const WORKSPACE_PROMPT_MIN_KEEP_RATIO = 0.5

/**
 * 底座 A（TUI）的 prompt 规划（纯函数；D58）。阶梯形状照抄 D15，被量的对象从
 * terminal.create 的 command 换成 workspace.create 的 prompt 字段。
 * **长度预算一律算在 applyFleetWrapUp 之后**：收尾指令净增 161 字符，正文 3990 看着安全、
 * 拼完就是 4151（真机 §44 的 sentLength:4100 就是这条算术），任何在 wrap 之前做的判长都会漏。
 *
 * 四档降级（只改发送时刻的拷贝，绝不回写 tasks.prompt）：
 * 1. wrap 后 ≤4096 → 原样发（带收尾指令），reason 'ok' / 'already' / 'size' / 'empty'；
 * 2. 超限 → 去掉收尾指令（净让 161）后 ≤4096 → 发正文，reason 'prompt_limit' + wrapUpRemoved；
 * 3. 仍超限 → 裁到 4096 前缀，条件是保留份额 ≥ WORKSPACE_PROMPT_MIN_KEEP_RATIO，
 *    reason 'prompt_truncated' + truncatedChars；
 * 4. 连这档都做不到（正文 >8192）→ reason 'prompt_overflow'、prompt 置空，由调用方 fail-fast。
 *
 * @param {string|null|undefined} prompt 库里/派发用的提示词（可能已被调度器拼过收尾指令）
 * @returns {{ prompt: string, reason: 'ok'|'already'|'size'|'empty'|'prompt_limit'|'prompt_truncated'|'prompt_overflow',
 *   rawLength: number, sentLength: number, limit: number, truncatedChars: number, wrapUpRemoved: boolean }}
 *   `rawLength` 恒为**不含收尾指令**的正文长度，审计要能靠它回推净增了多少。
 */
export function planWorkspacePromptDispatch(prompt) {
  const received = typeof prompt === 'string' ? prompt : ''
  const base = {
    // 调度器可能已经拼过指令，正文长度要按剥掉指令的口径记。
    rawLength: stripFleetWrapUp(received).length,
    limit: HOST_WORKSPACE_PROMPT_MAX,
    truncatedChars: 0,
    wrapUpRemoved: false
  }
  const wrap = applyFleetWrapUp(received)
  if (wrap.text === '') {
    return { ...base, prompt: '', reason: 'empty', sentLength: 0 }
  }
  if (wrap.text.length <= HOST_WORKSPACE_PROMPT_MAX) {
    return {
      ...base,
      prompt: wrap.text,
      reason: wrap.action === 'inject' ? 'ok' : wrap.reason,
      sentLength: wrap.text.length
    }
  }
  const stripped = stripFleetWrapUp(wrap.text)
  if (stripped.length <= HOST_WORKSPACE_PROMPT_MAX) {
    return {
      ...base,
      prompt: stripped,
      reason: 'prompt_limit',
      sentLength: stripped.length,
      wrapUpRemoved: stripped !== wrap.text
    }
  }
  const keep = HOST_WORKSPACE_PROMPT_MAX
  const truncatedChars = stripped.length - keep
  if (keep < Math.ceil(stripped.length * WORKSPACE_PROMPT_MIN_KEEP_RATIO)) {
    return { ...base, prompt: '', reason: 'prompt_overflow', sentLength: 0, truncatedChars }
  }
  return {
    ...base,
    prompt: stripped.slice(0, keep),
    reason: 'prompt_truncated',
    sentLength: keep,
    truncatedChars
  }
}

/**
 * 对已规划过的 prompt 做纯长度兜底：不再二次注入收尾指令，只在仍超限时截断。
 * 调度器路径上 command 必然已 ≤ 上限；这里防直接调用 runner（及将来新增调用点）漏做规划。
 * @returns {{ prompt: string, command: string|null, truncatedChars: number }}
 */
function fitPreparedHeadlessCommand(task) {
  const prompt = typeof task?.prompt === 'string' ? task.prompt : ''
  const command = tryBuildHeadlessCommand(task, prompt)
  if (command !== null && command.length <= HOST_TERMINAL_COMMAND_MAX) {
    return { prompt, command, truncatedChars: 0 }
  }
  const fitted = truncatePromptForCommand(task, prompt)
  return {
    prompt: fitted.prompt,
    command: fitted.command,
    truncatedChars: prompt.length - fitted.prompt.length
  }
}

/**
 * D58 阶梯第 4 档的文案（必须可行动：只报数字，派发方不知道该改什么，只能重来一遍）。
 * 两条出路点名到具体通道——注意 `briefPath` 在 createTask 阶段是**并进 prompt** 的（F-101），
 * 对底座 A 不减压；真正绕开本上限的是 D22c 的无头文件通道，所以要把 agentKind 一起说清。
 * @param {string} taskId
 * @param {{ rawLength: number, limit: number, truncatedChars: number }} plan
 */
function workspacePromptOverflowMessage(taskId, plan) {
  const safeBody = HOST_WORKSPACE_PROMPT_MAX - FLEET_WRAP_UP_DIRECTIVE.length
  return (
    `runner.launch(TUI): 任务 ${taskId} 的提示词正文 ${plan.rawLength} 字符，超过宿主 workspace.create 的 prompt 硬上限 ${plan.limit} 字符，` +
    `而裁到上限要丢掉 ${plan.truncatedChars} 字符（超过原文一半，阶梯判定为不可用），拒绝派发以免白烧一次 launch_failed。二选一：` +
    `① 改用 briefPath 文件通道（D22c：建任务时传 agentKind:'qoder-cli' 走无头底座，正文写成任务提示词文件、命令行只送指针 + ${DISPATCH_PROMPT_ATTACHMENT_FLAG}，不受本上限约束）；` +
    `② 缩短正文到 ${safeBody} 字符以内（= ${HOST_WORKSPACE_PROMPT_MAX} − 收尾指令 ${FLEET_WRAP_UP_DIRECTIVE.length}），这样正文和收尾指令都送得出去。`
  )
}

/**
 * @param {string|null} agentKind
 * @returns {string} workspace.create/agent.resume 的 `agent` 参数。
 */
function resolveAgentKind(agentKind) {
  const kind = agentKind ?? 'qoder'
  return AGENT_KIND_ALIASES[kind] ?? kind
}

/** fork rev 兜底只读一行 SHA，缓冲留 4KiB 足够；超时对齐 change-summary 的 commit log 口径。 */
const FORK_HEAD_MAX_BUFFER = 4096
const FORK_HEAD_TIMEOUT_MS = 5000
const defaultExecFile = promisify(execFileCallback)

/**
 * 宿主行不暴露 head 时，直接问 worktree 自己「你现在停在哪个 commit」。
 * 时机决定性质：调用点在 `terminal.create` 之前，worktree 里除了 fork 没有任何本任务的提交，
 * 所以取到的是 fork 点**观测值**，不是猜基线（真机 T-21 证明 `workspace.list` 根本没有 head 列，
 * 只靠回查等于空转——见 PRD §8.1 决议 25）。这是第 5 个 worker 直连 git 点，复用 `allowLocalDirectGit` 闸门。
 * @param {string} worktreePath worktree 绝对路径（交给 execFile 的 cwd，不拼进命令行）
 * @param {{ execFile?: (file: string, args: string[], options?: object) => Promise<{ stdout?: string }>,
 *   directGit?: { isEnabled: () => Promise<boolean> }, timeoutMs?: number, maxBuffer?: number }} [options]
 * @returns {Promise<string|null>} 闸门关 / 路径脏 / git 报错 / 输出不像 SHA 一律 null
 */
export async function readForkHead(
  worktreePath,
  {
    execFile = defaultExecFile,
    directGit = defaultDirectGitPolicy,
    timeoutMs = FORK_HEAD_TIMEOUT_MS,
    maxBuffer = FORK_HEAD_MAX_BUFFER
  } = {}
) {
  // 闸门先于参数校验：关掉的是一条通道，不是这一行的数据问题。
  if (!(await directGit.isEnabled())) {return null}
  const cwd = typeof worktreePath === 'string' ? worktreePath.trim() : ''
  if (cwd === '' || cwd.startsWith('-')) {return null}
  try {
    const result = await execFile('git', ['rev-parse', '--verify', 'HEAD'], {
      cwd,
      timeout: timeoutMs,
      maxBuffer,
      windowsHide: true
    })
    const sha = typeof result?.stdout === 'string' ? result.stdout.trim() : ''
    return /^[0-9a-f]{7,40}$/i.test(sha) ? sha : null
  } catch {
    return null
  }
}

/**
 * D69 主线解析的读取预算：`git worktree list --porcelain` 一次 spawn 就给出主工作树的
 * HEAD 与分支，不需要再补 rev-parse。候选数封顶——宿主列歪了也只止损，不无限打 git。
 */
const MAINLINE_TIMEOUT_MS = 5000
const MAINLINE_MAX_BUFFER = 256 * 1024
const MAINLINE_CANDIDATE_MAX = 8

/**
 * `git worktree list --porcelain` 的第一条记录即主工作树（git 的定义，不是启发式），
 * 它的 HEAD/branch 就是本项目仓库当前 checkout 的主线——与宿主给项目注册的默认基线无关。
 * @param {string} stdout @returns {{ path: string, sha: string, ref: string|null }|null}
 */
export function parsePrimaryWorktree(stdout) {
  const lines = (typeof stdout === 'string' ? stdout : '').split('\n')
  let path = ''
  let sha = ''
  let ref = null
  for (const raw of lines) {
    const line = raw.trim()
    if (line.startsWith('worktree ')) {
      if (path !== '') {break} // 第二条起是链接工作树（agent 分支），不是主线
      path = line.slice('worktree '.length).trim()
      continue
    }
    if (path === '') {continue}
    if (line.startsWith('HEAD ')) {sha = line.slice(5).trim()}
    else if (line.startsWith('branch '))
      {ref = line
        .slice(7)
        .trim()
        .replace(/^refs\/heads\//, '')}
  }
  if (path === '' || !/^[0-9a-f]{7,40}$/i.test(sha)) {return null}
  return { path, sha, ref: ref && ref !== 'HEAD' ? ref : null }
}

/**
 * 缺省 base 时把派单基线钉到「本项目 repo 的当前主线」，而不是宿主给项目注册的默认基线。
 * 真机 T-114…T-117 没传 base，宿主从上游 orca 快照 661efe8b 切 worktree（里面根本没有
 * plugins/ 目录），三个 agent 各自发明了恢复手段，change_summary 把 2 个提交报成 199 个。
 * 路径来自 workspace.list（同 task-actions.briefRootsOf 的用法），仓库真相只认 git 自己的读数。
 * @param {string} projectId @param {import('./orca-host.mjs').FleetOrcaHost} host
 * @param {{ execFile?: Function, directGit?: { isEnabled: () => Promise<boolean> }, timeoutMs?: number }} [options]
 * @returns {Promise<{ ref: string|null, sha: string|null, reason: string }>}
 *   reason: ok / gate_closed / no_candidate / git_failed
 */
export async function resolveProjectMainline(
  projectId,
  host,
  {
    execFile = defaultExecFile,
    directGit = defaultDirectGitPolicy,
    timeoutMs = MAINLINE_TIMEOUT_MS
  } = {}
) {
  // 闸门先于一切：关掉的是 worker 直连 git 这条通道，此时宁可不传 baseBranch 也不猜。
  if (!(await directGit.isEnabled())) {return { ref: null, sha: null, reason: 'gate_closed' }}
  const id = typeof projectId === 'string' ? projectId.trim() : ''
  if (id === '' || typeof host?.workspace?.list !== 'function') {
    return { ref: null, sha: null, reason: 'no_candidate' }
  }
  let rows
  try {
    rows = (await host.workspace.list({}))?.workspaces ?? []
  } catch {
    return { ref: null, sha: null, reason: 'no_candidate' }
  }
  const candidates = []
  for (const row of Array.isArray(rows) ? rows : []) {
    if (row?.projectId !== id || row?.kind === 'folder') {continue}
    const hostId = row?.hostId
    // 只认本机宿主（文档：local / ssh:… / runtime:… / null）：远端路径在本机 git 里根本不存在，
    // 拿它解析主线会比「不解析」更错。
    if (typeof hostId === 'string' && hostId !== '' && hostId !== 'local') {continue}
    const path = typeof row.path === 'string' ? row.path.trim() : ''
    if (path === '' || path.startsWith('-') || candidates.includes(path)) {continue}
    candidates.push(path)
    if (candidates.length >= MAINLINE_CANDIDATE_MAX) {break}
  }
  if (candidates.length === 0) {return { ref: null, sha: null, reason: 'no_candidate' }}
  let spawned = false
  for (const cwd of candidates) {
    try {
      spawned = true
      const result = await execFile(
        'git',
        ['--no-optional-locks', 'worktree', 'list', '--porcelain'],
        { cwd, timeout: timeoutMs, maxBuffer: MAINLINE_MAX_BUFFER, windowsHide: true }
      )
      const primary = parsePrimaryWorktree(result?.stdout)
      if (primary) {return { ref: primary.ref, sha: primary.sha, reason: 'ok' }}
    } catch {
      // 非工作树/超时都算这个候选失败，换下一个。
    }
  }
  return { ref: null, sha: null, reason: spawned ? 'git_failed' : 'no_candidate' }
}

/**
 * workspace.create 的 baseBranch 来源：显式 base 照旧透传；缺省时钉到解析出的主线，
 * 让宿主没有「它自己的默认基线」可走。解析不出来时**不传 baseBranch 并如实带回 reason**，
 * 由调度器落成降级记账——静默沿用宿主的坏默认值正是 D69 的病灶。
 * @returns {Promise<{ baseBranch?: string, baseResolution: object|null }>}
 */
async function forkBaseParam(host, task, execFile = defaultExecFile) {
  const explicit = typeof task.base === 'string' ? task.base.trim() : ''
  if (explicit !== '') {return { baseBranch: explicit, baseResolution: null }}
  const baseResolution = await resolveProjectMainline(task.projectId, host, { execFile })
  const start = baseResolution.ref ?? baseResolution.sha
  return { ...(start ? { baseBranch: start } : {}), baseResolution }
}

/**
 * 按 workspaceId 从 workspace.list 回查 worktree 元数据（branch / name / path / head）。
 * 尽力而为：list 抛错或行缺失时返回 {}，绝不抛错——launch 的主流程（workspaceId/paneKey）已成功。
 *
 * head 的用途（D69 之后收窄）：它是「宿主刚建完 worktree、agent 终端还没起」那一刻 worktree 的
 * HEAD commit，只作两件事——fleet.diff / change_summary 的 diff 起点，以及与 forkBaseParam 解析出的
 * 基线做对照（调度器据此判 baseMismatch）。**绝不再当作派单基线回写 tasks.base**：这个读数反映的是
 * 宿主实际从哪儿切的，宿主走默认基线时它就是那个坏值（真机 661efe8b）。
 * @param {import('./orca-host.mjs').FleetOrcaHost} host
 * @param {string} workspaceId
 * @returns {Promise<{ branch?: string, worktreeName?: string, worktreePath?: string, head?: string }>}
 */
async function resolveWorkspaceMeta(host, workspaceId) {
  try {
    const listed = await host.workspace.list({})
    const row = (Array.isArray(listed?.workspaces) ? listed.workspaces : []).find(
      (w) => w?.id === workspaceId
    )
    if (!row) {return {}}
    const meta = {}
    if (typeof row.branch === 'string' && row.branch !== '') {meta.branch = row.branch}
    if (typeof row.name === 'string' && row.name !== '') {meta.worktreeName = row.name}
    if (typeof row.path === 'string' && row.path !== '') {meta.worktreePath = row.path}
    // 宿主不暴露 head（真机即此情况）：改问 worktree 自己的 HEAD，仍是 fork 点观测。
    const head = typeof row.head === 'string' ? row.head.trim() : ''
    if (head !== '') {meta.head = head}
    else if (meta.worktreePath) {
      const fallback = await readForkHead(meta.worktreePath)
      if (fallback) {meta.head = fallback}
    }
    return meta
  } catch {
    return {}
  }
}

/**
 * 底座 B 派发（F-203）：workspace.create 只建 worktree（无 agent → host 只回 workspaceId，
 * plugin-host-workspace-create-bindings.ts:112-116），再 terminal.create 在该 workspace 的
 * 主机 shell 里跑无头 CLI（命令由 buildHeadlessCommand 组装，F-302 的 maxTurns 在此透传）。
 *
 * **E6 复用档**（`task.reuseWorkspaceId` 非空）：跳过 workspace.create，直接在既有 workspace 里
 * terminal.create 一条新命令。这是「超时自动续跑不动未提交改动」的落地手段——旧路每次都
 * workspace.create，宿主撞名时自己加 `-2`/`-3` 后缀另起一棵树（分支名同源，一并长出
 * `fleet-agent/agent-T-51-2` 那种东西），原树失去库里唯一指针、里面的活直接烂掉。
 * 复用树**不等于**复用 run：新一轮 CLI 进程照样是新的 `--max-turns` 回合预算，会话锚点由调度层决定
 * 接不接（接得上走 resume，接不上这里就是干净新会话）。
 * @param {import('./orca-host.mjs').FleetOrcaHost} host
 * @param {import('../../shared/fleet-store-contract.mjs').TaskRow & { reuseWorkspaceId?: string|null }} task
 * @param {Function} execFile D69 主线解析的 git 通道
 * @param {(taskId: string, meta: object) => Promise<{ depsReady: boolean, depChannel: object }>} attachDeps
 *   D72 依赖通道，**必须在 terminal.create 之前**调：无头 CLI 就是被这条命令起来的，
 *   agent 的头一个动作就可能要跑测试，通道晚一拍到手就等于没有。
 * @returns {Promise<{ runId: string, paneKey: string, sessionId: null,
 *   branch?: string, worktreeName?: string, worktreePath?: string, head?: string,
 *   depsReady: boolean, depChannel: object, baseResolution?: object }>}
 */
async function launchHeadless(host, task, execFile, attachDeps) {
  const reuseId = typeof task.reuseWorkspaceId === 'string' ? task.reuseWorkspaceId.trim() : ''
  // 复用轮不重新解析 fork 基线：树已经在原地，基线结论首轮就落进 tasks.base 了，
  // 再问一次宿主只会拿回一个用不上的默认基线。
  const fork = reuseId === '' ? await forkBaseParam(host, task, execFile) : { baseBranch: '' }
  const workspaceId =
    reuseId !== ''
      ? reuseId
      : (
          await host.workspace.create({
            projectId: task.projectId,
            name: task.worktreeName ?? `agent-${task.id}`,
            ...(fork.baseBranch ? { baseBranch: fork.baseBranch } : {}),
            setup: 'skip',
            open: false
          })
        ).workspaceId
  // 回查时机即 fork 点：create 已返回（worktree 建好）、terminal 还没起（agent 未产生任何提交）。
  // 这里的 head 是 fork 点**读数**，只作 diff 起点与 baseResolution 的对照，不当派单基线回写（D69）。
  const meta = await resolveWorkspaceMeta(host, workspaceId)
  // D72：通道建在起 CLI 之前（工作树此刻已经在磁盘上，agent 还没动）。
  const deps = await attachDeps(task.id, meta)
  // WP3.2 发送时刻注入（底座 B）：命令行里的 prompt 就是 agent 收到的首轮提示词，钩子在这条路上
  // 不会送（宿主按「插件代人工送字」处理）。只在**首轮 launch** 拼：续跑走 runner.resume 那条分支，
  // 送的是 task.text（人工补充文本），不经这里——所以答复不会被塞收尾指令。
  // D22c：调度器写好的提示词文件（task.promptFile）优先——命令行只拼指针 + --attachment，
  // 正文永不进 argv（PowerShell 5.1 会吃掉内嵌双引号，引用不是无损载体）。
  // 文件通道缺席（写入失败兜底 / 直接调用 runner）才走既有内联规划，D15 阶梯只在兜底路径生效。
  const promptFile = typeof task.promptFile === 'string' ? task.promptFile.trim() : ''
  let command
  if (promptFile !== '') {
    command = buildHeadlessCommand({ ...task, promptFile })
  } else {
    const plan = task.wrapUpPrepared
      ? fitPreparedHeadlessCommand(task)
      : planHeadlessDispatchPrompt(task)
    command = plan.command
  }
  if (command === null) {
    throw new Error('runner.launch(headless): 无头底座需要任务 prompt（无 TUI 首条消息通道）')
  }
  const terminal = await host.terminal.create({
    workspaceId,
    title: `fleet ${task.id}`,
    command
  })
  return {
    runId: workspaceId,
    paneKey: terminal.terminalId,
    sessionId: null,
    ...meta,
    ...deps,
    ...(fork.baseResolution ? { baseResolution: fork.baseResolution } : {})
  }
}

/**
 * 单条 stream-json 事件 → 归一化 headless 事件（纯函数，供 parseHeadlessTerminalLines 与测试）。
 * 形状参照 claude-code stream-json（assistant/result/system）并防御性兼容：
 * - assistant：文本取 message.content[] 里 type==='text' 的拼接；usage 取 message.usage；
 *   同一行的 type==='tool_use' 块归一化为 toolCalls（F-601 的 tool_call 事件源）。
 * - result：num_turns（turns）、is_error（isError）、usage 各 token 分量求和（tokens）、
 *   session_id（sessionId）；D19 另原样带出 subtype / terminal_reason / error_code（error_code
 *   真机是数字，统一转字符串）与 errors 前若干条——真机 T-65 的错误信号全在这几个字段里
 *   （subtype:error_max_turns, terminal_reason:max_turns, error_code:47902）。
 * - 其它类型（system / stream_event / user / 未知）：返回 null（丢弃）。
 * 任何字段缺失/类型不对都不抛错，如实省略。
 * @param {unknown} obj
 * @returns {{ kind: 'assistant'|'result', text?: string, toolCalls?: Array<{ tool: string, toolUseId?: string }>, usage?: { inputTokens?: number, outputTokens?: number }, isError?: boolean, numTurns?: number, tokens?: number, sessionId?: string, subtype?: string, terminal_reason?: string, error_code?: string, errors?: string[] }|null}
 */
export function classifyHeadlessEvent(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {return null}
  const record = /** @type {Record<string, unknown>} */ (obj)
  if (record.type === 'assistant') {
    const message = /** @type {Record<string, unknown>|undefined} */ (record.message)
    const content = Array.isArray(message?.content) ? message.content : []
    const text = content
      .filter(
        (part) =>
          part &&
          typeof part === 'object' &&
          /** @type {{type?: unknown}} */ (part).type === 'text' &&
          typeof (/** @type {{text?: unknown}} */ (part).text) === 'string'
      )
      .map((part) => /** @type {{text: string}} */ (part).text)
      .join('')
    const toolCalls = extractToolCalls(content)
    const usage = normalizeHeadlessUsage(message?.usage)
    return {
      kind: 'assistant',
      ...(text !== '' ? { text } : {}),
      ...(toolCalls.length > 0 ? { toolCalls } : {}),
      ...(usage ? { usage } : {})
    }
  }
  if (record.type === 'result') {
    const isError = record.is_error === true ? true : record.is_error === false ? false : undefined
    const numTurns =
      typeof record.num_turns === 'number' && Number.isFinite(record.num_turns)
        ? record.num_turns
        : undefined
    const tokens = sumHeadlessUsageTokens(record.usage)
    const sessionId =
      typeof record.session_id === 'string' && record.session_id !== ''
        ? record.session_id
        : undefined
    // D19：错误结束的判据都在 result 行上（真机 T-65）。字符串缺失省略，数字 error_code 转字符串。
    const subtype = asNonEmptyText(record.subtype)
    const terminalReason = asNonEmptyText(record.terminal_reason)
    const errorCode = asErrorCodeText(record.error_code)
    const errors = asErrorTextList(record.errors)
    return {
      kind: 'result',
      ...(isError !== undefined ? { isError } : {}),
      ...(numTurns !== undefined ? { numTurns } : {}),
      ...(tokens !== undefined ? { tokens } : {}),
      ...(sessionId !== undefined ? { sessionId } : {}),
      ...(subtype !== undefined ? { subtype } : {}),
      ...(terminalReason !== undefined ? { terminal_reason: terminalReason } : {}),
      ...(errorCode !== undefined ? { error_code: errorCode } : {}),
      ...(errors !== undefined ? { errors } : {})
    }
  }
  return null
}

/**
 * D19：result 行是否表示「错误结束」。真机（T-65）三类信号任一命中即算：
 * is_error=true、subtype 属 error* 类（如 error_max_turns）、terminal_reason 指向回合耗尽/失败。
 * 只读归一化后的 result 事件；形状不对一律 false——宁可按 done 收口，也绝不误判失败。
 * @param {{ isError?: boolean, subtype?: string, terminal_reason?: string }|null|undefined} result
 * @returns {boolean}
 */
export function isHeadlessResultError(result) {
  if (!result || typeof result !== 'object') {return false}
  const event = /** @type {{ isError?: unknown, subtype?: unknown, terminal_reason?: unknown }} */ (
    result
  )
  if (event.isError === true) {return true}
  if (typeof event.subtype === 'string' && /^error(\b|_|$)/i.test(event.subtype)) {return true}
  if (
    typeof event.terminal_reason === 'string' &&
    /max[_-]?turns|turn[_-]?limit|exhaust|error|fail|timeout|abort/i.test(event.terminal_reason)
  ) {
    return true
  }
  return false
}

/**
 * assistant content[] 的 tool_use 块 → F-601 归一化的工具调用条目（无块返回空数组）。
 * name 缺失时用 'unknown' 占位，让「有工具调用」这件事在时间线上仍然可见；id 缺失则省略。
 * @param {readonly unknown[]} content
 * @returns {Array<{ tool: string, toolUseId?: string }>}
 */
function extractToolCalls(content) {
  const calls = []
  for (const part of content) {
    if (!part || typeof part !== 'object' || Array.isArray(part)) {continue}
    const block = /** @type {Record<string, unknown>} */ (part)
    if (block.type !== 'tool_use') {continue}
    const tool = typeof block.name === 'string' && block.name !== '' ? block.name : 'unknown'
    const toolUseId = typeof block.id === 'string' && block.id !== '' ? block.id : undefined
    calls.push({ tool, ...(toolUseId !== undefined ? { toolUseId } : {}) })
  }
  return calls
}

/**
 * usage 对象 → { inputTokens, outputTokens }（字段缺失省略；非数值字段忽略）。
 * @param {unknown} usage
 */
function normalizeHeadlessUsage(usage) {
  if (!usage || typeof usage !== 'object' || Array.isArray(usage)) {return null}
  const record = /** @type {Record<string, unknown>} */ (usage)
  const inputTokens = asFiniteNumber(record.input_tokens)
  const outputTokens = asFiniteNumber(record.output_tokens)
  if (inputTokens === undefined && outputTokens === undefined) {return null}
  return {
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {})
  }
}

/**
 * usage 对象各 token 分量求和（input/output/cache_creation/cache_read 全计；无有效分量返回 undefined）。
 * @param {unknown} usage
 * @returns {number|undefined}
 */
function sumHeadlessUsageTokens(usage) {
  if (!usage || typeof usage !== 'object' || Array.isArray(usage)) {return undefined}
  const record = /** @type {Record<string, unknown>} */ (usage)
  const total =
    (asFiniteNumber(record.input_tokens) ?? 0) +
    (asFiniteNumber(record.output_tokens) ?? 0) +
    (asFiniteNumber(record.cache_creation_input_tokens) ?? 0) +
    (asFiniteNumber(record.cache_read_input_tokens) ?? 0)
  return total > 0 ? total : undefined
}

/** @param {unknown} value @returns {number|undefined} */
function asFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** @param {unknown} value @returns {string|undefined} */
function asNonEmptyText(value) {
  return typeof value === 'string' && value !== '' ? value : undefined
}

/** error_code 真机是数字（47902）；统一成字符串，避免下游按类型分支。 @param {unknown} value */
function asErrorCodeText(value) {
  if (typeof value === 'string' && value !== '') {return value}
  if (typeof value === 'number' && Number.isFinite(value)) {return String(value)}
  return undefined
}

/** result.errors 只留非空字符串前若干条（整体过长会把时间线 payload 撑大）。 */
const HEADLESS_RESULT_ERRORS_MAX = 5

/** @param {unknown} value @returns {string[]|undefined} */
function asErrorTextList(value) {
  if (!Array.isArray(value)) {return undefined}
  const texts = value
    .filter((item) => typeof item === 'string' && item !== '')
    .slice(0, HEADLESS_RESULT_ERRORS_MAX)
  return texts.length > 0 ? texts : undefined
}

/**
 * terminal.read 的行批 → 归一化事件（纯函数，跨 poll 复用同一 state）。
 * 防御性解析（F-203，实机待验证项的兜底）：
 * - 逐行尝试 JSON.parse；失败的行进折行缓冲，与后续行拼接重试（容忍 terminal 软折行/截断）；
 *   缓冲超过 HEADLESS_MAX_PENDING_LINES 行则丢弃（防噪声行永久卡住流）。
 * - 解析出的 JSON 必须是带 string `type` 的 object 才进入分类，否则按噪声行丢弃（CLI banner、提示符）。
 * - 按事件稳定 key 去重（terminal.read 无游标，同一窗口会重复读到旧行）：
 *   key = 稳定序列化串的散列，容量上限 HEADLESS_DEDUPE_WINDOW（FIFO 淘汰，见其 D83 注释）。
 *   **D83：这条 key 同时是落库的幂等键**——归一化事件不带这个字段（保持返回形状不变），调度器用
 *   headlessEventKey 重算同一个串，作为 `appendEvent({ dedupKey })` 的内容部分。
 *   内存里的 seen 会被逐出/被重启清零，库里的唯一索引不会。
 * @param {readonly string[]} lines terminal.read 的 lines（纯文本行，最旧在前）
 * @param {{ pending: string, pendingLines: number, seen: Map<string, true> }} state
 *   跨 poll 的解析状态（调用方持有；pending 为未闭合的折行缓冲）
 * @returns {Array<{ kind: 'assistant'|'result', text?: string, toolCalls?: Array<{ tool: string, toolUseId?: string }>, usage?: { inputTokens?: number, outputTokens?: number }, isError?: boolean, numTurns?: number, tokens?: number, sessionId?: string, subtype?: string, terminal_reason?: string, error_code?: string, errors?: string[] }>}
 */
export function parseHeadlessTerminalLines(lines, state) {
  const events = []
  for (const line of Array.isArray(lines) ? lines : []) {
    const raw = typeof line === 'string' ? line : ''
    // 折行拼接两种候选：直接拼接（terminal 软折行把一行 JSON 撕成多行，撕裂点可能在字符串字面量里，
    // 用 '\n' 拼回会得到非法 JSON）与 '\n' 拼接（兼容极端的缩进/多行输出）。任一解析成功即用。
    const candidates =
      state.pending === '' ? [raw] : [`${state.pending}${raw}`, `${state.pending}\n${raw}`]
    const candidateLines = state.pending === '' ? 1 : state.pendingLines + 1
    let obj
    let parsed = false
    for (const candidate of candidates) {
      try {
        obj = JSON.parse(candidate)
        parsed = true
        break
      } catch {
        // 尝试下一个拼接方式
      }
    }
    if (!parsed) {
      // 没解析成：要么是噪声行，要么是折行的一部分。丢弃明显不是 JSON 开头的行，
      // 否则进缓冲继续折叠；缓冲超限则整个丢弃（该事件残缺，不阻塞后续事件）。
      const looksLikeJson = /^\s*[{\[]/.test(state.pending === '' ? raw : state.pending)
      if (!looksLikeJson) {
        state.pending = ''
        state.pendingLines = 0
        continue
      }
      if (candidateLines > HEADLESS_MAX_PENDING_LINES) {
        state.pending = ''
        state.pendingLines = 0
        continue
      }
      // 缓冲按直接拼接形态记录（软折行重建；'\n' 形态只是解析候选，不入缓冲）
      state.pending = state.pending === '' ? raw : state.pending + raw
      state.pendingLines = candidateLines
      continue
    }
    state.pending = ''
    state.pendingLines = 0
    const classified = classifyHeadlessEvent(obj)
    if (!classified) {continue}
    const key = headlessEventKey(classified)
    if (state.seen.has(key)) {continue}
    // FIFO 去重窗口：Map 保持插入序，超限时淘汰最旧。
    if (state.seen.size >= HEADLESS_DEDUPE_WINDOW) {
      const oldest = state.seen.keys().next().value
      if (oldest !== undefined) {state.seen.delete(oldest)}
    }
    state.seen.set(key, true)
    events.push(classified)
  }
  return events
}

/**
 * D19 收口前取证：从终端尾部行里取「最后一条 type=result」并按 classifyHeadlessEvent 归一化。
 * 复用 parseHeadlessTerminalLines 的折行/噪声容忍逻辑（一次性 state，不看去重窗口）。
 * 读不到 result 行（终端已关/尾部已滚出/输出未落盘）返回 null——调用方按取证失败兜底，
 * 绝不因取证失败改变收口路径。
 * @param {readonly string[]|null|undefined} lines
 * @returns {{ kind: 'result', isError?: boolean, numTurns?: number, tokens?: number, sessionId?: string, subtype?: string, terminal_reason?: string, error_code?: string, errors?: string[] }|null}
 */
export function extractLastHeadlessResult(lines) {
  const events = parseHeadlessTerminalLines(lines, {
    pending: '',
    pendingLines: 0,
    seen: new Map()
  })
  for (let i = events.length - 1; i >= 0; i -= 1) {
    if (events[i]?.kind === 'result') {return events[i]}
  }
  return null
}

/**
 * D24 收口前取证判定：区分「result 行还没写完」与「确实没有 result 行」。
 *
 * WHY 不用 extractLastHeadlessResult 的 null 直接当「没有」：JSONL 是逐行落盘的，done 事件
 * 常早于 result 行写完的那个瞬间；此时尾部只有半行 `{"type":"result",…`，extract 解析失败
 * 返回 null，和「整段尾部根本没有 result 痕迹」没法区分，于是被误判成 absent（真机 D24）。
 *
 * 判定顺序：
 * 1. extractLastHeadlessResult 命中 → complete（带上归一化 result）；
 * 2. 否则从尾部倒查最后一个以 `{` 开头的物理行（软折行的续行不以 `{` 开头，结果的起始行必然
 *    是它）。该起始行起的拼接块里出现 `"type":"res…`（assistant 不可能以 res 开头，唯一命中
 *    result）→ partial（正在写，调用方继续重试）；
 * 3. 其余 → absent（尾部没有 result 痕迹；例如 assistant 半行、纯噪声、或空）。
 *
 * 只在 worker/main.mjs 的收口探针里用；折行/去重的既有能力全部下沉在 extract 里，这里不重写解析。
 * @param {readonly string[]|null|undefined} lines
 * @returns {{ state: 'complete', result: Exclude<ReturnType<typeof extractLastHeadlessResult>, null> }
 *   | { state: 'partial' } | { state: 'absent' }}
 */
export function judgeHeadlessResultTail(lines) {
  const result = extractLastHeadlessResult(lines)
  if (result !== null) {return { state: 'complete', result }}
  const list = Array.isArray(lines) ? lines : []
  let lastJsonStart = -1
  for (let i = list.length - 1; i >= 0; i -= 1) {
    if (typeof list[i] === 'string' && /^\s*\{/.test(list[i])) {
      lastJsonStart = i
      break
    }
  }
  if (lastJsonStart < 0) {return { state: 'absent' }}
  // 从起始行起的整块拼接（软折行续行全在内）；若已能完整解析，extract 早就命中，
  // 走到这里说明这块 JSON 还没闭合。出现 "type":"res 即认定是正在写的 result 行。
  const tailText = list.slice(lastJsonStart).join('')
  return /"type"\s*:\s*"res/.test(tailText) ? { state: 'partial' } : { state: 'absent' }
}

/**
 * 归一化事件的稳定 key（同一条 JSONL 重复读到 → 同 key）。D83 起它同时是**落库幂等键的内容部分**：
 * 调度器把它拼上 run 归属传给 `appendEvent({ dedupKey })`（fleet-store v6 的唯一索引），
 * 于是内存去重失效（键被逐出 / worker 重启清零）也不再产生重复行。
 * @param {unknown} event @returns {string}
 */
export function headlessEventKey(event) {
  return hashString(JSON.stringify(event) ?? '')
}

/** FNV-1a 32bit 散列（防 seen 集合存全量串）。 @param {string} text */
function hashString(text) {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(36)
}

/**
 * 从任务时间线收集「全部」launched 事件的 paneKey（D21：收口/多轮续跑关自己开的全部 fleet 终端）。
 * paneKey 的唯一合法来源就是这条通道——只认非空字符串、去重、保序；调用方再用 exclude 排除
 * 本轮新终端。绝不从 terminal.list 反查（宿主补的裸主终端不在插件关闭白名单里，关它必失败）。
 * @param {Array<{ kind?: string, payload?: { paneKey?: unknown }|null }>|null|undefined} events
 * @param {{ exclude?: string[] }} [opts] exclude：本次新拿到的 paneKey（新轮次不能把自己的终端关掉）
 * @returns {string[]}
 */
export function collectLaunchedPaneKeys(events, { exclude = [] } = {}) {
  const seen = new Set(
    (Array.isArray(exclude) ? exclude : []).filter((key) => typeof key === 'string' && key !== '')
  )
  const keys = []
  for (const event of Array.isArray(events) ? events : []) {
    if (event?.kind !== 'launched') {continue}
    const key = event?.payload?.paneKey
    if (typeof key !== 'string' || key === '' || seen.has(key)) {continue}
    seen.add(key)
    keys.push(key)
  }
  return keys
}

/** B（D22）派发失败观察窗口：派发后这段时间内没有 agent 事件就检查终端尾部。 */
export const DISPATCH_FAILURE_WINDOW_MS = 60_000

/** 提示符判定的启动静默期：派发初期提示符是正常快照，过了这段时间仍停在提示符才算失败。 */
const DISPATCH_PROMPT_SETTLE_MS = 15_000

/** CLI 立即失败的硬标记（qodercli / cmd / PowerShell 的报错口径）。 */
const DISPATCH_FAILURE_MARKERS = Object.freeze([
  'unknown option',
  'unrecognized argument',
  '不是内部或外部命令',
  '无法将',
  '无法识别',
  'is not recognized as'
])

/**
 * D29：命中行还必须像一条命令行错误。标记字面量也大量出现在源码、测试断言与 help 输出里——
 * T-80 读本文件时终端回显了标记数组，检测器就在自家源码里认出了自家标记。只做 includes 没有
 * 任何形态约束，所以这里再加一层：长度上限 + 行形态（见 isDispatchFailureLine）。
 */
const DISPATCH_FAILURE_LINE_MAX = 200

/** 行首 CLI 名或报错标签后跟冒号、紧接报错措辞（commander / argparse 的常见形态）。 */
const DISPATCH_CLI_ERROR_LINE =
  /^[A-Za-z][\w.+-]*\s*:\s*(?:error\b|unknown option\b|unrecognized argument\b|无法|不是)/i

/** 行首的 error 报错标签（Error: … / error: …）；锚在行首，源码/test 字符串里的同形片段不算。 */
const DISPATCH_ERROR_LABEL = /^error\s*[:：]/i

/** 本身就是错误措辞的标记（cmd / PowerShell 中文报错与 is not recognized as）。 */
const DISPATCH_INHERENT_ERROR_MARKERS = new Set([
  '不是内部或外部命令',
  '无法将',
  '无法识别',
  'is not recognized as'
])

/** 行首的带引号命令名（'qodercli' 不是内部或外部命令 / “qodercli” 无法识别）。 */
const DISPATCH_QUOTED_COMMAND = /^['"“][\w.+-]+['"”]\s*/i

/**
 * 命中行是否像一条真实的命令行错误（D29 形态约束）。
 * @param {string} line
 * @param {string} marker
 * @returns {boolean}
 */
function isDispatchFailureLine(line, marker) {
  if (line.length > DISPATCH_FAILURE_LINE_MAX) {return false}
  const trimmed = line.trim()
  if (trimmed.startsWith(marker)) {return true}
  if (DISPATCH_CLI_ERROR_LINE.test(trimmed) || DISPATCH_ERROR_LABEL.test(trimmed)) {return true}
  if (!DISPATCH_INHERENT_ERROR_MARKERS.has(marker)) {return false}
  // 中文/英文「找不到命令」本身就是错误措辞；仍要求行首像命令名（报错原文或带引号的命令名），
  // 挡住标记数组里的 '无法将', 与文档注释里作为散文引用的标记。
  return DISPATCH_QUOTED_COMMAND.test(trimmed)
}

/** 出现即说明 CLI 确实起来过（派发成功）的时间线事件类。 */
const DISPATCH_AGENT_EVENT_KINDS = new Set(['headless_output', 'headless_result', 'tool_call'])

const DISPATCH_EXCERPT_MAX_LINES = 20
const DISPATCH_EXCERPT_MAX_CHARS = 2_000

/**
 * # D84 —— 续跑会话核对 + 「终端已死」的可见性
 *
 * 真机 T-126 的两宗罪都发生在 `runner.resume` 之后：
 * ① CLI 没接上原会话（新开一个 0-turn 尸体），插件却把尸体的 session_id 补成下一轮的续跑锚点；
 * ② 终端随后从宿主消失，`pollEvents` 每轮 `terminal.read` 抛错被 `catch { continue }` 静默吞掉，
 *   任务白占 `running` 40 分钟，直到人工 cancel——看板上一个 `running`，没有任何解释。
 *
 * 本节只做「把已经发生的事实说出来并停止二次伤害」，不改派发判定：
 * - `judgeObservedSession`：观测到的 session_id 相对**本轮锚点**的五种关系（见其文档）。
 * - `SESSION_LOST_AUDIT_KIND`：`resume.session_lost`，带 oldSessionId/newSessionId/paneKey。
 *   锚点**绝不**被改写：观测到的新 id 不进事件（`sessionId` 摘掉、另存 `observedSessionId`），
 *   调度器的 `captureHeadlessSessionId` 因此永远拿不到尸体会话去补 launched。
 * - `SESSION_DISPLACED_AUDIT_KIND`：`session.displaced`（D84 残尾，审计 §48.31）。首轮锚点被
 *   **第二个**会话 id 顶掉——一次 qodercli 运行同时挂进程级与 agent 级两个 id，done 带的是
 *   进程级那个（projects 下没有 transcript）。同样只记录、不覆盖锚点。
 * - `RESUME_TRANSCRIPT_AUDIT_KIND`：`resume.transcript_unavailable`（D86）。发 `--resume=`
 *   **之前**正向核验锚点会话真有 transcript（`~/.qoder/projects/<projectKey>/<id>.jsonl`
 *   存在且字节数 > 0）；`absent` 才拒发（抛错 → 调度器回退全量重派），`unverifiable` 只记审计
 *   照发——不让槽位烧在一次注定 97ms 退出的进程上，也不因「布局不认识」把好会话打成空壳。
 * - `EMPTY_SPIN_TICK_THRESHOLD` / `pollEmptySpins`：「终端在、能读、但一轮下来什么都没吐」的
 *   判死候选——与 `TERMINAL_GONE_TICK_THRESHOLD`（终端不存在/读不通）是两条不同判据。
 * - `TERMINAL_READ_*`：`terminal.read` 的连续失败计数与两段审计（首次 / 达阈值）。
 * - `TERMINAL_GONE_TICK_THRESHOLD`：**以 tick 计**的判死阈值（pollEvents 每 tick 至多读一次，
 *   所以「连续 N 次失败」= 「连续 N 个 tick 读不到」）。取 6 = 默认 tickIntervalMs 5000 下约 30 秒。
 *   与墙钟护栏的先后关系：墙钟按 `TaskRow.timeoutSec ?? cfg.timeoutSec` 计（真机 T-126 那行是
 *   2700s ⇒ 45 分钟），terminal_gone 在第一个分钟级就收口，**必然先于**墙钟触发；两者互不改写——
 *   terminal_gone 直接迁 failed（不占用 autoResumeMax 预算、不 bump 熔断连败，与 dispatch_failed
 *   同口径：这是基础设施死亡，不是 agent 跑失败），墙钟那条路径完全不动，任务若已不在 running
 *   就被它自己的状态过滤跳过。判据是「连续 tick 数」而不是「大概几秒」：tick 间隔由运行期配置决定，
 *   用秒数表达会让同一份代码在不同 tick 配置下给出不同的死刑时刻。
 */
export const SESSION_LOST_AUDIT_KIND = 'resume.session_lost'
export const SESSION_DISPLACED_AUDIT_KIND = 'session.displaced'
export const RESUME_TRANSCRIPT_AUDIT_KIND = 'resume.transcript_unavailable'
export const TERMINAL_READ_FAILURE_AUDIT_KIND = 'terminal.read_failed'
export const TERMINAL_READ_UNREACHABLE_AUDIT_KIND = 'terminal.read_unreachable'
export const TERMINAL_GONE_TICK_THRESHOLD = 6
export const EMPTY_SPIN_TICK_THRESHOLD = 6

/**
 * 观测到的 session_id 与本轮续跑锚点的关系（纯函数，D84 判据单点）。
 * 锚点 = 时间线最后一条 'launched' 的 payload。五种结论：
 * - `ignore`：观测值为空（首轮事件流里还没有会话，没有任何可比的东西）。
 * - `same`：观测值与锚点一致——`--resume=` 真的接上了原会话（F-206 的验收形状）。
 * - `fill`：锚点还没有会话 id（首轮 launch 的 launched / 无 sessionId 的续跑记录），
 *   观测值是**首次**捕获，合法补记（这正是无头首轮拿不到会话 id 的唯一补齐通道）。
 * - `lost`：**本轮是续跑轮**（launched payload 带调度器 resumeClaimed 写的 `resumed: true`）
 *   且锚点有会话 id、观测值与之不同 ⇒ CLI 没接上原会话，自己新开了一个。
 * - `displaced`：**首轮**锚点已写定，之后又观测到别的会话 id ⇒ 这是同一次运行的**第二个**
 *   会话 id（真机 T-135：内层 agent 级 `702a39e1` 先填对，进程退出时外层进程级 `9a697ada`
 *   又来顶），锚点单向化要求只记录不覆盖。
 * 为什么用 `resumed` 标记区分 lost 与 displaced：lost 是「续跑失败」（要按失败取证、
 * 这一轮的会话上下文已经没了），displaced 是「同一轮里多认了一个空壳 id」（本轮照常干活，
 * 只是绝不能拿第二个 id 去续跑）——两种处置的审计与后续动作不同，但**都不许改锚点**。
 * @param {{ sessionId?: unknown, resumed?: unknown }|null|undefined} anchor 最后一条 launched 的 payload
 * @param {unknown} observedSessionId 事件里观测到的 session_id
 * @returns {{ action: 'ignore'|'same'|'fill'|'lost'|'displaced', anchorSessionId: string|null, observedSessionId: string|null }}
 */
export function judgeObservedSession(anchor, observedSessionId) {
  const clean = (value) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null)
  const observed = clean(observedSessionId)
  const anchorSessionId = clean(anchor?.sessionId)
  if (observed === null) {return { action: 'ignore', anchorSessionId, observedSessionId: null }}
  if (anchorSessionId === observed)
    {return { action: 'same', anchorSessionId, observedSessionId: observed }}
  if (anchorSessionId === null)
    {return { action: 'fill', anchorSessionId, observedSessionId: observed }}
  if (anchor?.resumed === true)
    {return { action: 'lost', anchorSessionId, observedSessionId: observed }}
  return { action: 'displaced', anchorSessionId, observedSessionId: observed }
}

/**
 * 按 D84 判据把一批归一化事件里的会话 id 收口（pollEvents / pollTaskEvents 共用，纯函数）。
 * `lost` / `displaced` 时**摘掉**事件上的 sessionId（下一轮的续跑锚点因此没机会被改写），但把
 * 观测值留在 `observedSessionId` 上——时间线仍要说「CLI 当时报的是哪一条会话」，取证不能为了
 * 安全就变瞎。锚点单向化：只有 `fill`（锚点还没会话 id）才允许把 id 写进事件。
 * @param {Array<{ sessionId?: string }>|null|undefined} events
 * @param {{ sessionId?: unknown, resumed?: unknown }|null|undefined} anchor
 * @returns {{ events: Array<Record<string, unknown>>,
 *   lost: { oldSessionId: string, newSessionId: string }|null,
 *   displaced: { oldSessionId: string, newSessionId: string }|null }}
 */
export function enforceSessionAnchor(events, anchor) {
  const list = Array.isArray(events) ? events : []
  let lost = null
  let displaced = null
  const out = []
  const flagOf = (action) => (action === 'lost' ? 'sessionLost' : 'sessionDisplaced')
  for (const event of list) {
    const verdict = judgeObservedSession(anchor, event?.sessionId)
    if (verdict.action !== 'lost' && verdict.action !== 'displaced') {
      out.push(event)
      continue
    }
    const pair = { oldSessionId: verdict.anchorSessionId, newSessionId: verdict.observedSessionId }
    if (verdict.action === 'lost') {lost = pair}
    else {displaced = pair}
    const { sessionId, ...rest } = /** @type {Record<string, unknown>} */ (event)
    out.push({
      ...rest,
      observedSessionId: verdict.observedSessionId,
      [flagOf(verdict.action)]: true
    })
  }
  return { events: out, lost, displaced }
}

/**
 * D86：无头会话 transcript 的磁盘位置（qodercli 按项目路径落盘）。
 * projectKey = 工作树绝对路径把 `:`、`\`、`/` 一律换成 `-`
 * （真机实例 `C--Users-Admin-orca-workspaces-orca-fleet-console-agent-T-135`）。
 * @param {string} worktreePath 工作树绝对路径
 * @returns {string|null} 形状不合（空/非字符串）→ null
 */
export function headlessProjectKey(worktreePath) {
  if (typeof worktreePath !== 'string') {return null}
  const trimmed = worktreePath.trim().replace(/[\\/]+$/, '')
  if (trimmed === '') {return null}
  return trimmed.replace(/[:\\/]/g, '-')
}

/**
 * 锚点会话的 transcript 路径（不落盘、不猜别的目录）：
 * `${homeDir}/.qoder/projects/<projectKey>/<sessionId>.jsonl`。
 *
 * ## 与 D37 的边界（两条相反口径为什么同时成立）
 * `worker/main.mjs` 的 `collectFailureScene` 白纸黑字写着「WHY 不去读 ~/.qoder/projects/**.jsonl：
 * 那是宿主所有路径，越界且不可维护」。本节确实要摸那个目录——不矛盾，因为 **D37 禁的是「拿宿主
 * 转录内容当崩溃现场的素材」，不是「知道那个目录存在」**。
 *
 * 允许（探针做的全部，越出这一格就回到 D37 的越界）：
 * - 按上面的固定形状拼出**一个**确定路径（不 glob、不列目录内容、不试别的布局）；
 * - 对它 `stat`，只取「在不在 + 字节数 > 0」这一条布尔；
 * - 把 status / reason / bytes 记进插件自己的审计行 `resume.transcript_unavailable`。
 *
 * 仍禁止（D37 原样有效）：
 * - 读转录**内容**（open / readFile / 解析 jsonl 行）——崩溃现场只从插件已入账的时间线事件拼；
 * - 依赖宿主落盘格式（版本、字段名、轮次编号）做任何判断，这里只依赖「非空 = 会话真的活过」；
 * - 把宿主路径或内容透传到出参以外：返回体只有 path / bytes / status / reason，且 path 只进审计，
 *   不写进任务时间线。
 *
 * 为什么这一条值得破例：它是 D86 缺陷唯一可行的**发命令之前**的正向校验。真机 T-135 的锚点被
 * 进程级空壳 id 顶掉后，CLI 进 route 97ms 干净退出、exit 0、0 turn——终端尾部没有 result 行、
 * usage 是 0、任务照常 running，派发前插件手上没有任何可判的东西；只有磁盘上的 transcript 能提前
 * 说出「这个 id 是空壳」，否则每次都白烧一个并发槽位。
 *
 * @param {{ sessionId?: unknown, worktreePath?: unknown, homeDir?: unknown }} input
 * @returns {string|null} 任一要素缺失/脏值 → null（调用方按「无法核验」处理）
 */
export function headlessTranscriptPath({ sessionId, worktreePath, homeDir = homedir() }) {
  const session = typeof sessionId === 'string' ? sessionId.trim() : ''
  const home = typeof homeDir === 'string' ? homeDir.trim() : ''
  const projectKey = headlessProjectKey(worktreePath)
  if (session === '' || home === '' || projectKey === null) {return null}
  if (!/^[\w.-]+$/.test(session)) {return null} // 脏 id 绝不当作路径片段拼进 fs
  return join(home, '.qoder', 'projects', projectKey, `${session}.jsonl`)
}

/**
 * 锚点会话 transcript 的**布局三元组**（文件 + 两级目录），探针据此区分「目录级缺席」与
 * 「文件级缺席」。projectKey 是插件对宿主 slug 规则的重写（见 `headlessProjectKey`），
 * 所以目录开不开得动本身就是一个证据：开不动 ⇒ 我们对宿主落盘布局的理解可能已经失效。
 * @param {{ sessionId?: unknown, worktreePath?: unknown, homeDir?: unknown }} input
 * @returns {{ path: string, projectDir: string, projectsRoot: string }|null} 形状不合 → null
 */
function headlessTranscriptLayout({ sessionId, worktreePath, homeDir = homedir() }) {
  const path = headlessTranscriptPath({ sessionId, worktreePath, homeDir })
  if (path === null) {return null}
  const projectsRoot = join(/** @type {string} */ (homeDir).trim(), '.qoder', 'projects')
  return { path, projectsRoot, projectDir: join(projectsRoot, headlessProjectKey(worktreePath)) }
}

/**
 * D86 正向核验：锚点会话到底有没有 transcript（存在且字节数 > 0）。
 * 只 stat、只读布尔——它读的是宿主所有路径，因此边界见 `headlessTranscriptPath` 上方那条
 * 「与 D37 的边界」清单（允许什么 / 仍禁止什么），这里不复述。
 * 三态返回，调用方按状态处置：
 * - `resumable`：transcript 在且有内容 → 可以发 `--resume=`。
 * - `absent`：**目录看得到**而那个 sessionId 文件不存在或 0 字节 → 这个会话 id 是空壳（真机
 *   `9a697ada` 的形状），发 `--resume=` 只会得到一个 97ms 干净退出的进程 → 必须回退全量重派。
 * - `unverifiable`：路径要素缺失 / stat 因权限一类的原因失败（不是 ENOENT）/ **两级目录本身开不动**
 *   （reason `projects_layout_unknown` = `~/.qoder/projects` 不在，`project_dir_unknown` =
 *   该 projectKey 目录不在）——没有证据说它不存在，**不因核验不了而拒绝续跑**（宁照旧行为发出去）。
 *
 * 目录级缺席为什么绝不能算 `absent`：projectKey 是插件在 `headlessProjectKey` 里**重写**的宿主
 * slug 规则。宿主哪天改目录命名（换分隔符、加哈希、挪根目录），按 `absent` 处理就会对**所有**会话
 * 一致地判「不可续跑」——每次续跑都退化成全量重派（贵，且没人会察觉原因）。目录开不动只说明
 * 「我们对宿主布局的理解可能已失效」，那是**没有证据**，不是**证据表明没有**；单个 sessionId
 * 文件缺席（父目录明明看得见）才是空壳的正向证据。
 * @param {{ fs?: { stat?: (p: string) => Promise<{ size?: number, isFile?: () => boolean }> },
 *   homeDir?: string, worktreePath?: unknown, sessionId?: unknown }} input
 *   注入的 `fs.stat` 会被调**三次**（projects 根 → projectKey 目录 → transcript 文件），
 *   单测的假 fs 要按路径区分，别对三个路径给同一个答案。
 * @returns {Promise<{ status: 'resumable'|'absent'|'unverifiable', path: string|null,
 *   bytes: number|null, reason: string }>}
 */
export async function probeHeadlessTranscript({
  fs = nodeFsPromises,
  homeDir = homedir(),
  worktreePath,
  sessionId
} = {}) {
  const layout = headlessTranscriptLayout({ sessionId, worktreePath, homeDir })
  if (layout === null) {
    return { status: 'unverifiable', path: null, bytes: null, reason: 'transcript_path_unknown' }
  }
  const path = layout.path
  const stat = typeof fs?.stat === 'function' ? fs.stat : null
  if (stat === null) {
    return { status: 'unverifiable', path, bytes: null, reason: 'fs_stat_unsupported' }
  }
  // 方案漂移守卫（先目录后文件）：两级目录里任何一级开不动，就还没资格谈「文件不存在」。
  // ENOENT / ENOTDIR 在这里是「布局不认识」⇒ unverifiable（照发 --resume）；文件级同样两个码
  // 才是「空壳」⇒ absent（回退全量重派）。其它错误码（EPERM 一类）本来就一直是 unverifiable。
  for (const [dir, layoutReason] of [
    [layout.projectsRoot, 'projects_layout_unknown'],
    [layout.projectDir, 'project_dir_unknown']
  ]) {
    try {
      await stat(dir)
    } catch (cause) {
      const code = typeof cause?.code === 'string' ? cause.code : ''
      const reason =
        code === 'ENOENT' || code === 'ENOTDIR'
          ? layoutReason
          : code === ''
            ? 'stat_failed'
            : `stat_${code.toLowerCase()}`
      return { status: 'unverifiable', path, bytes: null, reason }
    }
  }
  let stats
  try {
    stats = await stat(path)
  } catch (cause) {
    const code = typeof cause?.code === 'string' ? cause.code : ''
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return {
        status: 'absent',
        path,
        bytes: 0,
        reason: code === 'ENOENT' ? 'no_such_file' : 'not_a_directory'
      }
    }
    return {
      status: 'unverifiable',
      path,
      bytes: null,
      reason: code === '' ? 'stat_failed' : `stat_${code.toLowerCase()}`
    }
  }
  const bytes = Number.isFinite(stats?.size) ? Number(stats.size) : null
  if (bytes === null)
    {return { status: 'unverifiable', path, bytes: null, reason: 'stat_size_missing' }}
  if (bytes === 0) {return { status: 'absent', path, bytes: 0, reason: 'empty_transcript' }}
  return { status: 'resumable', path, bytes, reason: 'ok' }
}

/**
 * F-735 **目录级**转录活体探针：worktree 的 qodercli 转录自上一 tick 以来有没有变大——empty_spin
 * 前两道活体信号都依赖 launched.payload.paneKey 指对面板（真机 T-180 就被这个缝误杀），这条不看面板。
 * 与 `probeHeadlessTranscript`（D86，按 sessionId 核验单个文件）互不改写：判死面对的正是「还没有
 * result、因此手上没有会话 id」的任务，所以这里只在 `~/.qoder/projects/<projectKey>/` 取最新 mtime
 * 的 `*.jsonl`，只回答「有没有在长」。纪律（越界清单见 `headlessTranscriptPath` 上方 D37 边界）：
 * 只做 stat / lstat / readdir，**绝不读正文**（转录里有口令、私有路径、模型原文）；reparse 条目
 * （符号链接 / junction）由 lstat 判掉即跳过，绝不 realpath 之后再往里走（文件级一律 lstat，因此
 * 压根不跟随链）；任何一步抛错都收进 unverifiable，**探针绝不抛穿调度循环**。四态里只有 growing
 * 携带否决权，其余三态只是「没有增长证据」，不构成反向的判死证据：quiet 字节数没再变（含变小）、
 * absent 目录看得见而里面没有可读尺寸的 `*.jsonl`、unverifiable 路径缺失 / 布局开不动 / 抛错 /
 * **没有上一 tick 的样本可比**（worker 重启即失忆，重启后第一个采样 tick 因此没有否决权）。
 * @param {{ fs?: object, homeDir?: string, worktreePath?: unknown, prevBytes?: unknown }} input
 *   假 fs 要**按路径区分**（projects 根、转录目录、每个候选文件的答案都不同）。
 * @returns {Promise<{ status: 'growing'|'quiet'|'absent'|'unverifiable', path: string|null,
 *   bytes: number|null, mtimeMs: number|null, reason: string }>} 取不到的格子一律 null，
 *   **不许用 0 冒充「没有转录」**。
 */
export async function probeHeadlessTranscriptGrowth({
  fs = nodeFsPromises,
  homeDir = homedir(),
  worktreePath,
  prevBytes = null
} = {}) {
  const unverifiable = (reason) => ({ status: 'unverifiable', ...BLANK_PROBE, reason })
  const home = typeof homeDir === 'string' ? homeDir.trim() : ''
  const projectKey = headlessProjectKey(worktreePath)
  if (home === '' || projectKey === null) {return unverifiable('transcript_dir_unknown')}
  const callable = (v) => typeof v === 'function'
  if (!callable(fs?.stat) || !callable(fs?.readdir) || !callable(fs?.lstat)) {
    return unverifiable('fs_probe_unsupported')
  }
  const missing = (cause) => cause?.code === 'ENOENT' || cause?.code === 'ENOTDIR'
  const reasonOf = (prefix, cause) =>
    typeof cause?.code === 'string' && cause.code !== ''
      ? `${prefix}_${cause.code.toLowerCase()}`
      : `${prefix}_failed`
  const projectsRoot = join(home, '.qoder', 'projects')
  const projectDir = join(projectsRoot, projectKey)
  // WHY 先看根：根开不动 = 宿主落盘布局可能已漂移，那是「没有证据」而不是「证据表明没有」（同 D86）。
  try {
    await fs.stat(projectsRoot)
  } catch (cause) {
    return unverifiable(missing(cause) ? 'projects_layout_unknown' : reasonOf('stat', cause))
  }
  let entries
  try {
    entries = await fs.readdir(projectDir, { withFileTypes: true })
  } catch (cause) {
    // 根在而本 worktree 的目录不在 = 这个工作树确实还没有转录落盘（不是布局漂移）。
    if (missing(cause)) {return { status: 'absent', ...BLANK_PROBE, reason: 'project_dir_missing' }}
    return unverifiable(reasonOf('readdir', cause))
  }
  const linkish = (v) => typeof v?.isSymbolicLink === 'function' && v.isSymbolicLink() === true
  const junction = (v) => typeof v?.isJunction === 'function' && v.isJunction() === true
  let best = null
  for (const entry of Array.isArray(entries) ? entries : []) {
    const name = typeof entry?.name === 'string' ? entry.name : ''
    const isDir = typeof entry?.isDirectory === 'function' && entry.isDirectory()
    if (!name.endsWith('.jsonl') || isDir || linkish(entry) || junction(entry)) {continue}
    const path = join(projectDir, name)
    let stats
    try {
      stats = await fs.lstat(path) // 只 lstat：判掉 reparse 就止步于此，绝不 realpath 往里走。
    } catch {
      continue // 看不见的候选不进结论：既不是增长证据，也不是判死证据。
    }
    const bytes = Number.isFinite(stats?.size) ? Number(stats.size) : null
    if (bytes === null || linkish(stats) || junction(stats)) {continue}
    const mtimeMs = Number.isFinite(stats?.mtimeMs) ? Number(stats.mtimeMs) : null
    if (best === null || (mtimeMs ?? 0) > (best.mtimeMs ?? 0)) {best = { path, bytes, mtimeMs }}
  }
  if (best === null) {return { status: 'absent', ...BLANK_PROBE, reason: 'no_transcript_files' }}
  const prev = Number.isFinite(prevBytes) ? Number(prevBytes) : null
  if (prev === null) {return { status: 'unverifiable', ...best, reason: 'no_previous_sample' }}
  if (best.bytes > prev) {return { status: 'growing', ...best, reason: 'bytes_increased' }}
  const why = best.bytes === prev ? 'bytes_unchanged' : 'bytes_shrank'
  return { status: 'quiet', ...best, reason: why }
}

/** PowerShell/cmd 提示符样式（末行以 > 结尾，如 `PS C:\wt>` / `C:\wt>`）。 */
const PROMPT_LINE = /^(?:PS\s+)?[A-Za-z]:\\[^>]*>\s*$/

/**
 * D84 空转判据的正向证据：终端尾部有没有**任何**一条 stream-json 事件行。
 * 一次真在干活的无头运行，stdout 上至少会留下一条 JSON 行（assistant / result / init 之类），
 * 且 terminal.read 每次都是**从尾部重读整段**（HEADLESS_READ_MAX_LINES 行窗口）——所以尾部
 * 一条 JSON 行都没有，意味着这一轮从头到尾没吐过任何结构化输出（97ms 干净退出的形状）。
 * 与 terminal_gone 的分工：那条要求 `terminal.read` **抛错**（终端不存在/读不通），
 * 本条要求**读得通、内容为零产出**。
 * @param {readonly string[]|null|undefined} lines
 * @returns {boolean}
 */
export function hasHeadlessEventLine(lines) {
  return (Array.isArray(lines) ? lines : []).some(
    (line) => typeof line === 'string' && isJsonEventLine(line)
  )
}

/**
 * 从终端尾部行判定「CLI 立即失败」（D22 B，纯函数）。
 * 口径：
 * - 命中硬标记、且命中行本身像一条命令行错误（D29：长度 ≤200 且有报错形态）→ cli_error。
 *   源码/测试/help 里的标记字面量因不满足形态约束而被排除。
 * - 无硬标记、无任何 stream-json 事件行、末条非空行是 shell 提示符，且调用方允许（已过启动静默期）
 *   → prompt_returned（命令执行完即回提示符，agent 从未建会话）。
 * - 见到 stream-json 事件行说明 CLI 确实起来过，提示符不再作为失败证据。
 * @param {readonly string[]|null|undefined} lines
 * @param {{ allowPrompt?: boolean }} [opts] allowPrompt：是否已过启动静默期（调用方按 elapsed 决定）
 * @returns {{ failed: boolean, reason: 'cli_error'|'prompt_returned'|null, matched: string|null, excerpt: string }}
 */
export function classifyDispatchFailure(lines, { allowPrompt = false } = {}) {
  const tail = (Array.isArray(lines) ? lines : [])
    .filter((line) => typeof line === 'string')
    .map((line) => line.trimEnd())
    .filter((line) => line.trim() !== '')
  const excerpt = tail
    .slice(-DISPATCH_EXCERPT_MAX_LINES)
    .join('\n')
    .slice(-DISPATCH_EXCERPT_MAX_CHARS)
  for (const marker of DISPATCH_FAILURE_MARKERS) {
    if (tail.some((line) => line.includes(marker) && isDispatchFailureLine(line, marker))) {
      return { failed: true, reason: 'cli_error', matched: marker, excerpt }
    }
  }
  const hasJson = tail.some(isJsonEventLine)
  if (allowPrompt && !hasJson) {
    const last = tail.at(-1)
    if (last !== undefined && PROMPT_LINE.test(last)) {
      return { failed: true, reason: 'prompt_returned', matched: last.trim(), excerpt }
    }
  }
  return { failed: false, reason: null, matched: null, excerpt }
}

/**
 * 创建 RunnerPort。
 * @param {import('./orca-host.mjs').FleetOrcaHost} host host 桥（createOrcaHost 返回值）。
 * @param {{ store: { listEvents?: (taskId: string) => Promise<Array<{ id: number, kind: string, payload: object|null, at: string }>>,
 *   listTasks?: (filter?: { status?: string|string[] }) => Promise<Array<{ id: string, agentKind?: string|null, status?: string }>>,
 *   appendAudit?: (kind: string, detail?: object|null) => Promise<void> } }} deps
 *   store 用于读任务时间线（resume/cancel 定位 workspace/终端）与无头事件轮询（pollEvents 列
 *   running 的无头任务）；写事件/写 usage 归调度器（tick 的 ingest 步骤）；appendAudit 用于
 *   无头续跑命令超限截断（D15）、底座 A prompt 越界降级的留痕（D58）与工作树依赖通道（D72），
 *   可缺省。
 *   execFile 是主线解析（D69）的 git 通道注入点，单测据此不打真 git；缺省走 node:child_process。
 *   depFs / depDirectGit / depPlatform 是 D72 依赖通道的注入点（同一份 execFile 复用）：单测据此
 *   不打真文件系统，生产调用点（worker/main.mjs）一个参数都不用改。
 * @returns {import('../scheduler/runner-contract.mjs').RunnerPort}
 */
export function createOrcaRunner(
  host,
  {
    store,
    execFile = defaultExecFile,
    depFs = nodeFsPromises,
    depDirectGit = defaultDirectGitPolicy,
    depPlatform = process.platform,
    depHomedir = homedir
  } = {}
) {
  if (!host || typeof host.workspace?.create !== 'function') {
    throw new TypeError('createOrcaRunner 需要 host（createOrcaHost 的返回值）')
  }
  if (!store || typeof store.listEvents !== 'function') {
    throw new TypeError('createOrcaRunner 需要 store.listEvents（读时间线定位 workspace/终端）')
  }

  /**
   * 最后一条 'launched' 事件的 payload：{ runId(=workspaceId), paneKey(=terminalId), sessionId? }。
   * @param {string} taskId
   */
  const lastLaunchPayload = async (taskId) => {
    const lastLaunched = lastLaunchedEvent(await store.listEvents(taskId))
    return lastLaunched ? (lastLaunched.payload ?? {}) : null
  }

  /**
   * D83：pollEvents 的跨 poll 解析状态。键是 **taskId + paneKey**，不是一个任务一份——
   * 无头底座一轮派发 = 一个 terminal（resume 在同 worktree 新开终端），terminal.read 只可能
   * 回到本终端的行，所以「一个 paneKey 一份记忆」正好等于「去重记忆随 run 生命周期存活」：
   * 老 run 的键不会因为新 run 的读取被挤掉，续跑的重复也不会被上一轮的 seen 误吞。
   * 折行缓冲 + 去重记忆（parseHeadlessTerminalLines 的 state）+ D84 的 `resume.session_lost` 去重键。
   * @type {Map<string, { pending: string, pendingLines: number, seen: Map<string, true>, sessionLostKey?: string }>} */
  const pollStateByRun = new Map()

  /**
   * 取（并登记）某任务某一轮的解析状态。paneKey 缺失时退回 taskId 单键——那种情况没有终端可读，
   * pollEvents / pollTaskEvents 都在拿到 payload.paneKey 之后才走到这里，纯兜底。
   * @param {string} taskId @param {unknown} paneKey
   */
  const pollStateFor = (taskId, paneKey) => {
    const key = typeof paneKey === 'string' && paneKey !== '' ? `${taskId}\n${paneKey}` : taskId
    let state = pollStateByRun.get(key)
    if (!state) {
      state = { pending: '', pendingLines: 0, seen: new Map() }
      pollStateByRun.set(key, state)
    }
    return state
  }

  /**
   * D84：`terminal.read` 的连续失败流水（taskId → 连续次数 + 已记到哪一段）。
   * 键集合只覆盖「本轮 listTasks 里还在 running 的无头任务」，pollEvents 每轮剪一次。
   * @type {Map<string, { paneKey: string|null, consecutive: number, firstNoted: boolean, goneNoted: boolean }>}
   */
  const readFailuresByTask = new Map()

  /**
   * D84 空转流水（taskId → 本轮终端键 + 连续「读得通但零产出」的 tick 数 + F-735 的转录采样基线）。
   * 与 readFailuresByTask 互斥：那条记「读不通」（terminal_gone），这条记「读得通、什么都没吐」。
   * 本轮 paneKey 一变（续跑开新终端）或任一 tick 真有新事件/尾部出现 JSON 行 → 归零重计。
   * `bytes` 是上一 tick 目录级转录探针读到的字节数（F-735 的跨 tick 比较基线，**没采过样就是 null**）；
   * `vetoedCount` 是这张表被转录证据否决过的次数。两个键都随表一起清理（任务离开 running 即剪），
   * 不另开内存态。整张表是内存态：**worker 重启即失忆**，后果见 pollEmptySpins 的采样注释。
   * @type {Map<string, { paneKey: string|null, ticks: number, bytes?: number|null, vetoedCount?: number }>}
   */
  const silenceByTask = new Map()

  /**
   * D84：本轮「读得通但零产出」的 tick 计数（同步、不抛错）。三个条件同时成立才 +1：
   * 本次 poll 没产出新事件、终端尾部一条 stream-json 事件行都没有、终端键与上一 tick 一致。
   * @param {string} taskId @param {{ paneKey?: unknown }|null} payload @param {unknown} lines
   * @param {number} newEvents
   */
  const noteRoundSilence = (taskId, payload, lines, newEvents) => {
    const paneKey = typeof payload?.paneKey === 'string' ? payload.paneKey : null
    const quiet = newEvents === 0 && !hasHeadlessEventLine(lines)
    if (!quiet) {
      silenceByTask.delete(taskId)
      return
    }
    const prev = silenceByTask.get(taskId)
    const sameRun = prev !== undefined && prev.paneKey === paneKey
    // 同一轮才把 F-735 的采样基线带过去：续跑换了终端就是换了一轮，上一轮的字节数无从比较。
    silenceByTask.set(taskId, {
      paneKey,
      ticks: sameRun ? prev.ticks + 1 : 1,
      bytes: sameRun ? (prev.bytes ?? null) : null,
      vetoedCount: sameRun ? (prev.vetoedCount ?? 0) : 0
    })
  }

  /**
   * F-735：目录级转录采样。工作树路径优先取 running 行（`store.listTasks` 的 camelCase 投影），取不到
   * 退回 launched payload（调度器派发时写过一份，元数据落库失败也不拖垮派发）。外层这道 catch 挡的是
   * 探针 IO 收口**之外**的意外（`depHomedir` 抛错一类）：pollEmptySpins 抛穿 = 空转通道本轮全体哑火，
   * 那等于把「误杀一个在跑的派发」换成「谁都收不了口」——比误杀更糟。
   * @param {{ worktreePath?: unknown }} row @param {{ worktreePath?: unknown }|null} payload
   * @param {number|null|undefined} prevBytes
   */
  const sampleTranscript = async (row, payload, prevBytes) => {
    const pick = (v) => (typeof v === 'string' && v.trim() !== '' ? v : null)
    const worktreePath = pick(row?.worktreePath) ?? pick(payload?.worktreePath)
    const deps = { fs: depFs, homeDir: depHomedir(), worktreePath, prevBytes }
    try {
      return await probeHeadlessTranscriptGrowth(deps)
    } catch {
      return { ...BLANK_PROBE, status: 'unverifiable', reason: 'probe_failed' }
    }
  }

  /**
   * F-735：把这一 tick 的采样记回 `silenceByTask`（**不另开一份没人清理的内存态**；键、裁剪、
   * 归零全沿用 D84 那条表）。`vetoed` 为真时顺带把 ticks 清零——与 sawAgentEvent 那条同一形状。
   * 采样给不出字节数（布局漂移 / 目录缺席）就把基线清成 null：宁可下一 tick 无从比较而不否决，
   * 也不拿一个可能来自别的会话文件的旧数字去凑 `growing`。
   * @param {string} key @param {{ paneKey: string|null, ticks: number, vetoedCount?: number }} entry
   * @param {{ bytes: number|null }} transcript @param {boolean} vetoed
   */
  const stashTranscriptSample = (key, entry, transcript, vetoed) => {
    silenceByTask.set(key, {
      paneKey: entry.paneKey,
      ticks: vetoed ? 0 : entry.ticks,
      bytes: transcript.bytes,
      vetoedCount: (entry.vetoedCount ?? 0) + (vetoed ? 1 : 0)
    })
  }

  /** 本轮 rows 里在跑的无头任务 id 集合（两条 poll 状态表共用的裁剪依据）。 @param {unknown[]} rows */
  const liveHeadless = (rows) =>
    new Set(
      (Array.isArray(rows) ? rows : [])
        .filter((row) => row?.id && isHeadlessAgentKind(row.agentKind))
        .map((row) => String(row.id))
    )

  /**
   * D84：一次 terminal.read 失败的记账。**首次**与**达阈值**各落一条审计（含 taskId/paneKey/
   * 连续次数），中间次数只累加——这条通道的目的不是记录每一轮，而是让「读不到终端」第一次就
   * 留下时间戳，并在够判死的时刻给出可核对的数字（真机 T-126 是 40 分钟零痕迹）。
   * 审计失败绝不影响轮询。
   * @param {string} taskId @param {unknown} paneKey @param {unknown} cause
   * @returns {{ consecutive: number, gone: boolean }}
   */
  const noteReadFailure = async (taskId, paneKey, cause) => {
    const entry = readFailuresByTask.get(taskId) ?? {
      paneKey: null,
      consecutive: 0,
      firstNoted: false,
      goneNoted: false
    }
    entry.consecutive += 1
    if (typeof paneKey === 'string' && paneKey !== '') {entry.paneKey = paneKey}
    readFailuresByTask.set(taskId, entry)
    const gone = entry.consecutive >= TERMINAL_GONE_TICK_THRESHOLD
    if (typeof store.appendAudit !== 'function') {return { consecutive: entry.consecutive, gone }}
    const message = cause instanceof Error ? cause.message : String(cause)
    try {
      if (entry.consecutive === 1 && !entry.firstNoted) {
        entry.firstNoted = true
        await store.appendAudit(TERMINAL_READ_FAILURE_AUDIT_KIND, {
          taskId,
          paneKey: entry.paneKey,
          consecutive: 1,
          tickThreshold: TERMINAL_GONE_TICK_THRESHOLD,
          message: message.slice(0, 200)
        })
      } else if (gone && !entry.goneNoted) {
        entry.goneNoted = true
        await store.appendAudit(TERMINAL_READ_UNREACHABLE_AUDIT_KIND, {
          taskId,
          paneKey: entry.paneKey,
          consecutive: entry.consecutive,
          tickThreshold: TERMINAL_GONE_TICK_THRESHOLD,
          message: message.slice(0, 200)
        })
      }
    } catch {
      // 记账失败不影响轮询（与 resume.command_truncated 同口径）。
    }
    return { consecutive: entry.consecutive, gone }
  }

  /**
   * D84：续跑轮观测到新会话——落 `resume.session_lost`（同 (old,new) 组合每任务只落一次，
   * 去重键挂在 poll 状态上：terminal.read 每 tick 重读尾部，不去重会把 audit 表刷成噪声）。
   * @param {string} taskId @param {object} payload @param {{ sessionLostKey?: string }} state
   * @param {{ oldSessionId: string, newSessionId: string }} lost
   */
  const auditSessionLost = async (taskId, payload, state, lost) => {
    const key = `${lost.oldSessionId}|${lost.newSessionId}`
    if (state.sessionLostKey === key) {return}
    state.sessionLostKey = key
    await writeSessionDisplacement(taskId, payload, SESSION_LOST_AUDIT_KIND, lost)
  }

  /**
   * D84 残尾（§48.31）：首轮锚点写定后又观测到**别的**会话 id = 同一次 qodercli 运行的外层
   * （进程级）id，projects 下没有它的 transcript。锚点单向化要求只记录、不覆盖，落
   * `session.displaced`（同一 (anchor,observed) 组合每任务只落一次，去重键挂 poll 状态）。
   * @param {string} taskId @param {object} payload @param {{ sessionDisplacedKey?: string }} state
   * @param {{ oldSessionId: string, newSessionId: string }} displaced
   */
  const auditSessionDisplaced = async (taskId, payload, state, displaced) => {
    const key = `${displaced.oldSessionId}|${displaced.newSessionId}`
    if (state.sessionDisplacedKey === key) {return}
    state.sessionDisplacedKey = key
    await writeSessionDisplacement(taskId, payload, SESSION_DISPLACED_AUDIT_KIND, displaced)
  }

  /** 两条会话位移审计的同一写法（字段名与 resume.session_lost 逐字对齐，便于台账并读）。 */
  const writeSessionDisplacement = async (taskId, payload, kind, pair) => {
    try {
      await store.appendAudit?.(kind, {
        taskId,
        oldSessionId: pair.oldSessionId,
        newSessionId: pair.newSessionId,
        paneKey: typeof payload?.paneKey === 'string' ? payload.paneKey : null
      })
    } catch {
      // 记账失败不改变「锚点没被改写」这条保护（events 已在上游摘掉 sessionId）。
    }
  }

  /** 读任务时间线；失败返回 null（探针按「本轮不可判定」跳过）。 @param {string} taskId */
  const readTimeline = async (taskId) => {
    try {
      return await store.listEvents(taskId)
    } catch {
      return null
    }
  }

  /**
   * D72：launch 的两个底座出口共用这一个动作——补依赖通道 + 把结论落在两处：
   * ① launch 返回值（`depsReady` / `depChannel`）；② `worktree.deps` 审计（带 taskId，fleet.why
   *    把它与时间线并读，评审侧由此能判断「agent 说套件通过」有没有可复现的依赖前提）。
   * WHY 审计而不是 TaskRow 字段：调度器只把 branch/worktreeName/worktreePath/base 四个键写进
   * setTaskWorktree 与 'launched' payload（fleet-scheduler.mjs:1333-1336），而调度器与 store 契约
   * 都不在本任务的所有权内——审计是隔离层自己就有写权的通道（同 prompt.truncated / D58）。
   * 本函数不抛错（通道自己不抛，记账再包一层）：agent 已经起来了，这里的职责是留证据，
   * 不是把派发结果改判成 launch_failed。
   * @param {string} taskId @param {{ worktreePath?: string }} meta
   * @returns {Promise<{ depsReady: boolean, depChannel: object }>}
   */
  const attachDeps = async (taskId, meta) => {
    const outcome = await ensureWorktreeDependencyChannel(meta?.worktreePath ?? '', {
      fs: depFs,
      execFile,
      directGit: depDirectGit,
      platform: depPlatform
    })
    try {
      await store.appendAudit?.(DEP_CHANNEL_AUDIT_KIND, {
        taskId,
        ...outcome.depChannel,
        depsReady: outcome.depsReady
      })
    } catch {
      // 记账失败不影响派发本身（与 prompt.truncated / resume.command_truncated 同口径）。
    }
    return outcome
  }

  return {
    /**
     * 派发全新 run：按 agentKind 路由底座——TUI（底座 A，F-202）或无头 CLI（底座 B，F-203）。
     * 两者都经 workspace.create 建 worktree 隔离；无头路径不传 agent/prompt（只建 worktree），
     * 再 terminal.create 跑无头命令。
     * `task.reuseWorkspaceId` 非空 = E6 超时自动续跑轮：**不建新工作树**（无头在原 workspace 里
     * 直接 terminal.create；底座 A 没有这条面，如实抛错而不是偷偷换树）。
     * @param {import('../../shared/fleet-store-contract.mjs').TaskRow & { reuseWorkspaceId?: string|null }} task
     * @returns {Promise<{ runId: string, paneKey?: string, sessionId?: string|null,
     *   branch?: string, worktreeName?: string, worktreePath?: string, head?: string,
     *   baseResolution?: { ref: string|null, sha: string|null, reason: string },
     *   depsReady: boolean,
     *   depChannel: { state: string, via: string|null, linkPath: string|null, target: string|null,
     *     reason: string, error?: string } }>}
     *   branch/worktreeName/worktreePath/head 来自 workspace.list 按 workspaceId 回查（真实值，见文件头）；
     *   回查失败时省略。head 是回查时刻 worktree 的 HEAD commit，只作 diff 起点与基线对照，
     *   不作基线回写（D69）。baseResolution 只在调用方没给 base 时返回：本次交给宿主的
     *   baseBranch 是怎么解析出来的（ref/sha/reason），显式 base 时不带这个键。
     *   depsReady/depChannel 恒有值（D72）：这棵树到底有没有依赖，以及那个结论是怎么来的。
     *   sessionId 仅无头路径返回，恒 null（会话 id 出现在事件流后由 pollEvents 补记）。
     */
    async launch(task) {
      if (!task?.projectId) {
        throw new Error('runner.launch: 任务缺少 projectId，无法定位 orca 项目')
      }
      if (isHeadlessAgentKind(task.agentKind)) {
        return launchHeadless(host, task, execFile, attachDeps)
      }
      // E6：底座 A（TUI）没有「在既有 workspace 里重开一个 agent」的宿主面
      // （workspace.create 是唯一入口，而它撞名时宿主会加后缀另建一棵树）。
      // 宁可如实抛错让调度层显式收口成 launch_failed，也绝不静默换树——换树就是原树连同
      // 未提交改动一起失去库里指针（真机 fleet-agent/agent-T-51-2 / agent-T-51-3）。
      if (typeof task.reuseWorkspaceId === 'string' && task.reuseWorkspaceId.trim() !== '') {
        throw new Error(
          `runner.launch: 任务 ${task.id} 要求复用 workspace ${task.reuseWorkspaceId.trim()}，` +
            '但底座 A（TUI）只能在 workspace.create 里起 agent，没有同树重开的宿主面；拒绝另建一棵新树'
        )
      }
      // WP3.2 发送时刻注入（底座 A / TUI）：`workspace.create` 的 prompt 就是 agent 的首条消息
      // （真机 T-37 的 Qoder 会话 JSONL 里首条 user 消息与它逐字相同），而这条通道不触发
      // `agent.prompt.before`。拼在局部变量里、用**浅拷贝**的语义传给宿主——task 本身一个字段都不动，
      // 库里的 tasks.prompt 保持原文（看板 / fleet.why / 审计的口径要求）。
      // D58：拼完之后再算长度预算（宿主对 prompt 另有 ≤4096 的硬上限，见 HOST_WORKSPACE_PROMPT_MAX），
      // 越界走阶梯降级并留 prompt.truncated 审计；裁到不可用直接拒派，绝不让宿主以 invalid_params 打死
      // 一次没有补救出口的 launch_failed（§44）。
      const plan = planWorkspacePromptDispatch(task.prompt)
      if (plan.reason === 'prompt_overflow') {
        throw new Error(workspacePromptOverflowMessage(task.id, plan))
      }
      if (plan.wrapUpRemoved || plan.truncatedChars > 0) {
        try {
          await store.appendAudit?.('prompt.truncated', {
            taskId: task.id,
            rawLength: plan.rawLength,
            sentLength: plan.sentLength,
            limit: plan.limit,
            truncatedChars: plan.truncatedChars,
            wrapUpRemoved: plan.wrapUpRemoved,
            via: 'workspace.create'
          })
        } catch {
          // 记账失败不影响派发本身（与 resume.command_truncated 同口径）。
        }
      }
      const fork = await forkBaseParam(host, task, execFile)
      const result = await host.workspace.create({
        projectId: task.projectId,
        name: task.worktreeName ?? `agent-${task.id}`,
        ...(fork.baseBranch ? { baseBranch: fork.baseBranch } : {}),
        agent: resolveAgentKind(task.agentKind),
        ...(plan.prompt ? { prompt: plan.prompt } : {}),
        setup: 'skip',
        open: false
      })
      const meta = await resolveWorkspaceMeta(host, result.workspaceId)
      // D72：底座 A 的 agent 与 worktree 是 workspace.create 一步做完的（宿主内部就起会话），
      // 所以这里的通道建在 agent 之后——仍是「树建好、评审复跑之前」落定，差别只在 agent 头几秒
      // 可能还撞不到依赖（底座 B 没有这个窗口，见 launchHeadless）。
      const deps = await attachDeps(task.id, meta)
      return {
        runId: result.workspaceId,
        ...(result.terminalId ? { paneKey: result.terminalId } : {}),
        ...meta,
        ...deps,
        ...(fork.baseResolution ? { baseResolution: fork.baseResolution } : {})
      }
    },

    /**
     * 带答复续跑已有会话（F-206），两个底座都复用同一 workspace（worktree 不变，只新开终端）：
     * - 底座 A（TUI）：`agent.resume { workspaceId, agent, sessionId }`；带 `opts.answer` 时再往
     *   paneKey `terminal.sendText` 注入答复。此路径原样不动。
     *   WP3.2 的收尾指令**首轮 only**：续跑送的是人工补充文本（answer / detail.text），它不是
     *   「一次交付」，不该被要求再提交一次；所以这里既不读 task.prompt 也不拼 directive。
     * - 底座 B（无头）：qodercli 的会话按项目路径落盘，`--resume=<sessionId>`（D84 等号形式，
     *   见 HEADLESS_RESUME_FLAG）在同 worktree 里即接回首轮同一会话——所以只 `terminal.create`
     *   一条带 --resume 的新命令，答复正文（text）作为新一轮 prompt。sessionId 缺失一律抛错：
     *   静默省略 --resume 会悄悄新开会话，丢掉「复用同一会话」这条验收语义；形状不合
     *   isSafeHeadlessSessionId 同样抛错（脏值拼进交给 shell 的一行命令 = 改 argv 结构）。
     *   **D86**：拼命令之前再过 `probeHeadlessTranscript`——锚点会话在磁盘上没有 transcript 就
     *   抛错并落 `resume.transcript_unavailable`，调度器据此回退全量重派，而不是发一次
     *   注定 97ms 干净退出的 `--resume=`。
     * @param {import('../../shared/fleet-store-contract.mjs').TaskRow & {
     *   text?: string, sessionId?: string|null, workspaceId?: string|null, paneKey?: string|null,
     *   permissionMode?: string|null, model?: string|null }} task 兼容两种调用形状：调度器传 TaskRow（会话定位回读
     *   'launched' 事件），答复续跑调用方传扁平对象（text/sessionId/workspaceId 显式给出，优先于时间线）。
     * @param {{ answer?: string }} [opts]
     * @returns {Promise<{ runId: string, paneKey?: string, sessionId?: string }>}
     */
    async resume(task, opts = {}) {
      if (isHeadlessAgentKind(task?.agentKind)) {
        const payload = await lastLaunchPayload(task.id)
        const pick = (v) => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null)
        const sessionId = pick(task.sessionId) ?? pick(payload?.sessionId)
        const workspaceId = pick(task.workspaceId) ?? pick(payload?.runId)
        const text = pick(task.text) ?? pick(opts.answer)
        if (sessionId === null) {
          throw new Error(
            `runner.resume: 任务 ${task.id} 无头续跑需要 launched 事件里的 sessionId（--resume=<id> 复用同一会话），拒绝静默新开首轮`
          )
        }
        if (workspaceId === null) {
          throw new Error(
            `runner.resume: 任务 ${task.id} 无头续跑需要复用 launched 事件里的 workspace（同一 worktree），时间线没有 'launched' 记录且未传 workspaceId`
          )
        }
        if (text === null) {
          throw new Error(
            `runner.resume: 任务 ${task.id} 无头续跑需要答复文本（text）——无头没有 TUI 输入通道，新 prompt 就是答复正文`
          )
        }
        // D84：锚点形状先收口（不等 fitPreparedHeadlessCommand 的 try/catch 把抛错折成
        // command===null 再报一句误导人的「缺答复文本」）。抛错=调度器回退 launch，可见。
        const resumeFlag = headlessResumeArg(sessionId)
        // D86：发 `--resume=` **之前**正向核验锚点会话真有 transcript（存在且非空）。
        // 真机 T-135：锚点被进程级会话 id 顶掉后，projects 下压根没有那个 id 的 jsonl，
        // CLI 进 route 后 97ms 干净退出、exit 0、0 turn——槽位白烧一次注定秒退的进程。
        // absent（目录看得见、文件不存在/0 字节）→ 记审计 + 抛错，调度器 resumeClaimed 接住后
        // 回退**全量重派**；unverifiable（路径要素缺失 / stat 权限失败 / projects 或 projectKey
        // 目录开不动 = 宿主布局方案漂移）→ 只记审计照发，没有证据就不改判。
        const worktreePath = pick(task.worktreePath) ?? pick(payload?.worktreePath)
        const transcript = await probeHeadlessTranscript({
          fs: depFs,
          homeDir: depHomedir(),
          worktreePath,
          sessionId
        })
        if (transcript.status !== 'resumable') {
          try {
            await store.appendAudit?.(RESUME_TRANSCRIPT_AUDIT_KIND, {
              taskId: task.id,
              sessionId,
              status: transcript.status,
              reason: transcript.reason,
              bytes: transcript.bytes,
              ...(transcript.path !== null ? { transcriptPath: transcript.path } : {}),
              ...(worktreePath !== null ? { worktreePath } : {})
            })
          } catch {
            // 记账失败不改变核验结论（下面该拒还是拒）。
          }
          if (transcript.status === 'absent') {
            throw new Error(
              `runner.resume: 任务 ${task.id} 的锚点会话 ${sessionId} 没有 transcript（${transcript.reason}），` +
                `拒发 ${resumeFlag} 以免启动一个注定秒退的进程；改走全量重派`
            )
          }
        }

        // D15 同口径兜底：续跑命令也受 terminal.create 的 4096 字符上限约束；超限就截断答复正文
        // （续跑文本不拼收尾指令，只有这一档降级），宁可少送尾巴也不能让宿主以 invalid_params 拒绝。
        const resumePlan = fitPreparedHeadlessCommand({
          agentKind: task.agentKind,
          prompt: text,
          maxTurns: task.maxTurns,
          permissionMode: task.permissionMode,
          model: task.model,
          resumeSessionId: sessionId
        })
        if (resumePlan.command === null || !resumePlan.command.includes(resumeFlag)) {
          throw new Error(
            `runner.resume: 任务 ${task.id} 的续跑命令没能拼出 ${resumeFlag}（答复文本或会话锚点不可用），拒绝发出以免 CLI 新开会话`
          )
        }
        if (resumePlan.truncatedChars > 0) {
          try {
            await store.appendAudit?.('resume.command_truncated', {
              taskId: task.id,
              rawLength: text.length,
              sentLength: resumePlan.prompt.length,
              truncatedChars: resumePlan.truncatedChars,
              commandLength: resumePlan.command.length
            })
          } catch {
            // 记账失败不影响续跑本身。
          }
        }
        const terminal = await host.terminal.create({
          workspaceId,
          title: `fleet ${task.id}`,
          command: resumePlan.command
        })
        return { runId: workspaceId, paneKey: terminal.terminalId, sessionId }
      }
      const payload = await lastLaunchPayload(task.id)
      if (!payload?.runId) {
        throw new Error(`runner.resume: 任务 ${task.id} 时间线没有 'launched' 记录，无法续跑`)
      }
      if (!payload.sessionId) {
        throw new Error(
          `runner.resume: 任务 ${task.id} 没有 sessionId 记录（M2 接入 agent.status.changed 链路后支持答复续跑）`
        )
      }
      const result = await host.agent.resume({
        workspaceId: payload.runId,
        agent: resolveAgentKind(task.agentKind),
        sessionId: payload.sessionId
      })
      if (opts.answer && payload.paneKey) {
        await host.terminal.sendText({
          terminalId: payload.paneKey,
          text: opts.answer,
          enter: true
        })
      }
      return { runId: payload.runId, paneKey: result.terminalId ?? payload.paneKey }
    },

    /**
     * 尽力而为停止任务对应的终端（不改任务状态）。
     * @param {import('../../shared/fleet-store-contract.mjs').TaskRow} task
     */
    async cancel(task) {
      const payload = await lastLaunchPayload(task.id)
      if (!payload?.paneKey) {
        throw new Error(`runner.cancel: 任务 ${task.id} 时间线没有终端记录（paneKey），无法取消`)
      }
      await host.terminal.close({ terminalId: payload.paneKey })
    },

    /**
     * D21：尽力关闭某任务「全部已记录」的 fleet 终端（只关插件自己开的，宿主补的裸主终端不在
     * 插件关闭白名单里，一律不碰）。paneKey 由调用方从时间线收集后传入；未传时本方法自己从
     * store.listEvents 收集（paneKey 的唯一合法来源）。单个 terminal.close 失败只收进 failed，
     * 不影响其余终端；**永不抛错**——调用方据此只记审计、不改任务状态。
     * @param {import('../../shared/fleet-store-contract.mjs').TaskRow} task
     * @param {{ paneKeys?: string[] }} [opts]
     * @returns {Promise<{ closed: string[], failed: Array<{ paneKey: string, reason: string }> }>}
     */
    async closeTaskTerminals(task, { paneKeys } = {}) {
      let derived = []
      if (!Array.isArray(paneKeys)) {
        try {
          derived = await store.listEvents(task.id)
        } catch {
          derived = [] // 时间线读不到就没有可确认归属的终端，安全返回空结果（不抛错）。
        }
      }
      const keys = Array.isArray(paneKeys)
        ? collectLaunchedPaneKeys(
            paneKeys.map((paneKey) => ({ kind: 'launched', payload: { paneKey } }))
          )
        : collectLaunchedPaneKeys(derived)
      const closed = []
      const failed = []
      const close = host.terminal?.close
      if (typeof close !== 'function') {
        return {
          closed,
          failed: keys.map((paneKey) => ({ paneKey, reason: 'host.terminal.close 不可用' }))
        }
      }
      for (const paneKey of keys) {
        try {
          await host.terminal.close({ terminalId: paneKey })
          closed.push(paneKey)
        } catch (cause) {
          failed.push({ paneKey, reason: cause instanceof Error ? cause.message : String(cause) })
        }
      }
      return { closed, failed }
    },

    /**
     * 无头底座事件轮询（F-203/F-303，调度器 tick 调；可选方法，fake runner 可不实现）。
     * 列出 running 的无头任务，逐个 terminal.read 最新输出并解析（折行/去重状态跨 poll 保持），
     * 返回 [{ taskId, events }]。只读：写时间线/写 usage/状态迁移归调度器。
     * host 不支持 terminal.read（host.has=false）或没有 running 的无头任务时返回 []。
     *
     * D19 真机（T-65）：`agent.status.changed done` 会在下一次 tick 之前就把任务收口成 wait_review，
     * result 行因此永远轮询不到（这里只列 running）。**不**在收口后补读 wait_review：result 行的
     * session_id 与收口事件的 sessionId 不同源（audit §22.6），补记会改写续跑会话；终态还受 D21
     * 关终端影响。改由 worker/main.mjs 在状态迁移前主动取证（extractLastHeadlessResult）。
     *
     * D84 补的两件事（都只记账，不改状态）：
     * - `terminal.read` 抛错累计**连续失败次数**并落两段审计（`terminal.read_failed` 首次 /
     *   `terminal.read_unreachable` 达 TERMINAL_GONE_TICK_THRESHOLD）；读到即归零。
     * - 事件里的 session_id 过 `enforceSessionAnchor`：续跑轮观测到不同会话 ⇒ 落
     *   `resume.session_lost` 并把该事件的 sessionId 摘掉（调度器因此拿不到尸体去补 launched）。
     * @returns {Promise<Array<{ taskId: string, events: Array<{ kind: 'assistant'|'result',
     *   text?: string, usage?: { inputTokens?: number, outputTokens?: number }, isError?: boolean,
     *   numTurns?: number, tokens?: number, sessionId?: string, subtype?: string,
     *   terminal_reason?: string, error_code?: string, errors?: string[] }> }>>}
     */
    async pollEvents() {
      if (typeof host.terminal?.read !== 'function' || typeof store.listTasks !== 'function') {
        return []
      }
      let supported = true
      try {
        supported = host.has ? host.has('terminal.read') : true
      } catch {
        supported = true
      }
      if (!supported) {return []}
      const rows = await store.listTasks({ status: 'running' })
      const batches = []
      for (const row of Array.isArray(rows) ? rows : []) {
        if (!row?.id || !isHeadlessAgentKind(row.agentKind)) {continue}
        let payload
        try {
          payload = await lastLaunchPayload(row.id)
        } catch {
          continue
        }
        if (!payload?.paneKey) {continue}
        let read
        try {
          read = await host.terminal.read({
            terminalId: String(payload.paneKey),
            maxLines: HEADLESS_READ_MAX_LINES
          })
        } catch (cause) {
          // D84：终端可能已被关（任务收口），下轮再看——但**不再静默**：连续失败次数上账，
          // 首次与达阈值各落一条审计，判死候选由 pollGoneTerminals 交给调度器处置。
          await noteReadFailure(row.id, payload.paneKey, cause)
          continue
        }
        readFailuresByTask.delete(row.id)
        const state = pollStateFor(row.id, payload.paneKey)
        const events = parseHeadlessTerminalLines(read?.lines, state)
        // D84：续跑轮的会话锚点核对（判据与摘除见 enforceSessionAnchor）。
        const guarded = enforceSessionAnchor(events, payload)
        if (guarded.lost !== null) {await auditSessionLost(row.id, payload, state, guarded.lost)}
        if (guarded.displaced !== null)
          {await auditSessionDisplaced(row.id, payload, state, guarded.displaced)}
        if (guarded.events.length > 0) {batches.push({ taskId: row.id, events: guarded.events })}
        // D84 空转通道：读得通却零产出的连续 tick（判据与 terminal_gone 互补，见 pollEmptySpins）。
        noteRoundSilence(row.id, payload, read?.lines, guarded.events.length)
      }
      // D84：失败流水防膨胀——任务离开 running（收口/判死）后这条计数就没有读者了。
      const live = liveHeadless(rows)
      for (const taskId of [...readFailuresByTask.keys()]) {
        if (!live.has(taskId)) {readFailuresByTask.delete(taskId)}
      }
      for (const taskId of [...silenceByTask.keys()]) {
        if (!live.has(taskId)) {silenceByTask.delete(taskId)}
      }
      // 状态表防膨胀：只保留 running 无头任务的条目（键是 taskId+paneKey，按 taskId 裁剪）。
      // D83 注：剪掉的是**省下来的重复**，不是正确性——收口前补读（pollTaskEvents）若赶上状态已
      // 迁走、内存被剪，重读的行由库里的 dedup_key 唯一索引挡住，不再二次入账。
      if (pollStateByRun.size > 64) {
        for (const key of pollStateByRun.keys()) {
          const taskId = key.slice(0, key.indexOf('\n') === -1 ? key.length : key.indexOf('\n'))
          if (!live.has(taskId)) {pollStateByRun.delete(key)}
        }
      }
      return batches
    },

    /**
     * D84：「终端已经没了、而且什么都没回来」的判死候选（调度器 tick 调；只读，不改状态）。
     * 三个条件同时成立才返回：
     * 1. running 的无头任务，且 pollEvents 里 `terminal.read` **连续** 失败 ≥ TERMINAL_GONE_TICK_THRESHOLD
     *    次（= 连续那么多个 tick 读不到；读到过一次就归零，所以瞬态抖动不会凑够阈值）；
     * 2. 最后一条 'launched' 之后时间线里没有任何 agent 事件类（headless_output / headless_result /
     *    tool_call）——别的通道还在送东西就说明进程活着，只是终端句柄没了，那不是判死证据；
     * 3. 该 launched 确实有 paneKey（没派发过/派发没落库的是 reapLaunchOrphans 的活，不抢）。
     * 真机 T-126：resume 之后宿主 `orca agent list` 已无此终端，terminal.read 每轮抛错被
     * `catch { continue }` 吞掉，任务白占 running 40 分钟直到人工 cancel。
     * 读不到时间线（store 抖动）一律跳过——误杀一次真在跑的派发，比晚收口一个尸体更糟。
     * @returns {Promise<Array<{ taskId: string, paneKey: string, consecutiveReadFailures: number, tickThreshold: number }>>}
     */
    async pollGoneTerminals() {
      if (typeof store.listTasks !== 'function') {return []}
      let rows
      try {
        rows = await store.listTasks({ status: 'running' })
      } catch {
        return []
      }
      const gone = []
      for (const row of Array.isArray(rows) ? rows : []) {
        if (!row?.id || !isHeadlessAgentKind(row.agentKind)) {continue}
        const entry = readFailuresByTask.get(String(row.id))
        if (!entry || entry.consecutive < TERMINAL_GONE_TICK_THRESHOLD) {continue}
        const events = await readTimeline(row.id)
        if (events === null) {continue}
        const launchIndex = lastLaunchedIndex(events)
        if (launchIndex < 0) {continue}
        const paneKey = events[launchIndex]?.payload?.paneKey
        if (typeof paneKey !== 'string' || paneKey === '') {continue}
        const sawAgentEvent = events
          .slice(launchIndex + 1)
          .some((event) => DISPATCH_AGENT_EVENT_KINDS.has(event?.kind))
        if (sawAgentEvent) {continue}
        gone.push({
          taskId: String(row.id),
          paneKey,
          consecutiveReadFailures: entry.consecutive,
          tickThreshold: TERMINAL_GONE_TICK_THRESHOLD
        })
      }
      return gone
    },

    /**
     * D84 可见性：**终端在、读得通，但这一轮什么都没吐**的判死候选（调度器 tick 调；只读，不改状态）。
     * 与 pollGoneTerminals 是两条互补判据——那条的前提是 `terminal.read` **抛错**，真机 T-135 第二轮
     * 恰恰是「终端活着、进程 97ms 就干净退出了、缓冲区里一个字都没有」，那条完全不会命中，
     * 任务只能白占 running 等 2700s 墙钟。本条四个条件同时成立才返回：
     * 1. running 的无头任务，且 pollEvents 里**连续** EMPTY_SPIN_TICK_THRESHOLD 个 tick 都是
     *    「读得通 + 零新事件 + 尾部无任何 stream-json 事件行」（读到内容即归零，瞬态不会凑够）；
     * 2. 最后一条 'launched' 之后时间线里没有任何 agent 事件类（headless_output / headless_result /
     *    tool_call）——hook 通道等别的路还在送东西就说明进程活着，不是空转；
     * 3. 该 launched 有 paneKey（没落终端的是 reapLaunchOrphans 的活，不抢）；
     * 4. 读得到时间线（store 抖动一律跳过，误杀真在跑的派发比晚收口一个尸体更糟）。
     * F-735 的**否决闸**（只否决、不放行）：探针 `growing` ⇒ 本轮不报、计数清零，F-746 起窗口内每个
     * tick 都查（不再只看判死那一 tick）；`quiet`/`absent`/`unverifiable` 照报，探针不配合绝不拖住收口。
     * F-747 的**新鲜度闸**（只推迟、不否决）：凑满阈值那刻若转录 mtime 仍新鲜（< `EMPTY_SPIN_MTIME_GRACE_MS`，
     * 判据在 worker/host/spin-gate.mjs）则本 tick 不报，但 ticks **不清零**、`vetoedCount` 不 +1；探针
     * 拿不出 mtime 证据就照报。一条一直新鲜的转录由调度器墙钟收口——本闸不为推迟另设上限。
     * @returns {Promise<Array<{ taskId: string, paneKey: string, quietTicks: number, tickThreshold: number,
     *   launchedAt: string|null, transcriptStatus: string, transcriptBytes: number|null,
     *   transcriptMtimeMs: number|null, transcriptPath: string|null, transcriptReason: string,
     *   vetoedCount: number }>>} 探针格由调度器原样落库（迁移 detail 与审计同一组值，不另开口径）。
     */
    async pollEmptySpins() {
      if (typeof store.listTasks !== 'function') {return []}
      let rows
      try {
        rows = await store.listTasks({ status: 'running' })
      } catch {
        return []
      }
      const spins = []
      for (const row of Array.isArray(rows) ? rows : []) {
        if (!row?.id || !isHeadlessAgentKind(row.agentKind)) {continue}
        const key = String(row.id)
        const entry = silenceByTask.get(key)
        if (entry === undefined) {continue}
        // 达阈值之前也要采样：比较基线不提前攒起来，判死那一 tick 永远无从比较（worker 重启后同理）。
        let transcript = await sampleTranscript(row, null, entry.bytes)
        if (entry.ticks < EMPTY_SPIN_TICK_THRESHOLD) {
          // F-746：窗口内长过即否决。只看判死那一 tick 的末两样本会把 T-193 那种在跑派发判成空转。
          stashTranscriptSample(key, entry, transcript, transcript.status === 'growing')
          continue
        }
        const events = await readTimeline(row.id)
        if (events === null) {continue}
        const launchIndex = lastLaunchedIndex(events)
        if (launchIndex < 0) {continue}
        const payload = events[launchIndex]?.payload ?? null
        const paneKey = payload?.paneKey
        if (typeof paneKey !== 'string' || paneKey === '') {continue}
        const sawAgentEvent = events
          .slice(launchIndex + 1)
          .some((event) => DISPATCH_AGENT_EVENT_KINDS.has(event?.kind))
        if (sawAgentEvent) {
          silenceByTask.delete(key) // 别的通道在送东西：本轮计数作废。
          continue
        }
        if (transcript.reason === 'transcript_dir_unknown') {
          transcript = await sampleTranscript(row, payload, entry.bytes)
        }
        if (transcript.status === 'growing') {
          // F-735 唯一的否决权：转录在长 = 与面板无关的活体证据，本轮判死作废（计数清零，同
          // sawAgentEvent 那一支的形状）。quiet / absent / unverifiable 一律不改动原判据。
          stashTranscriptSample(key, entry, transcript, true)
          continue
        }
        const grace = decideSpinMtimeGrace({ transcript, nowMs: Date.now() })
        if (grace.defer) {
          // F-747 第二把闸：转录仍在写 = 与面板无关的活体证据，本 tick 不报。`vetoed` 刻意传 false——
          // 推迟不是否决：ticks 保持凑满、vetoedCount 不 +1，下一 tick 一旦不新鲜立刻照报。
          stashTranscriptSample(key, entry, transcript, false)
          continue
        }
        stashTranscriptSample(key, entry, transcript, false)
        spins.push({
          taskId: key,
          paneKey,
          quietTicks: entry.ticks,
          tickThreshold: EMPTY_SPIN_TICK_THRESHOLD,
          launchedAt: typeof events[launchIndex]?.at === 'string' ? events[launchIndex].at : null,
          transcriptStatus: transcript.status,
          transcriptBytes: transcript.bytes,
          transcriptMtimeMs: transcript.mtimeMs,
          transcriptPath: transcript.path,
          transcriptReason: transcript.reason,
          vetoedCount: entry.vetoedCount ?? 0
        })
      }
      return spins
    },

    /**
     * D24：单个任务的「收口前最后一次 ingest」读取。与 pollEvents 的唯一区别是**不按 running
     * 过滤**——调用方（worker/main.mjs → scheduler.ingestTaskEvents）在 done 事件迁状态之前
     * 针对这一个 taskId 调一次，把 terminal 尾部写成 result 行但还没被 tick 读到的事件补进时间线。
     *
     * WHY 单开一个方法而不放宽 pollEvents 的过滤：pollEvents 每 tick 遍历全部 running 任务，
     * 若改成也扫 wait_review/failed，已收口任务会被反复重读；跨 tick 去重只靠 state.seen（内存态、
     * worker 重启即失，D83 后按 taskId+paneKey 折叠、随 run 生命周期丢弃，落库还有 dedup_key
     * 唯一索引兜底），终态补读还可能改写
     * 续跑会话（result.sessionId 与收口事件不同源）。这个方法只在收口那一刻单次调用，边界清晰。
     *
     * 折行缓冲：terminal.read 每次都从尾部重读完整行，旧 pending 前缀若和新行拼在一起会制造
     * 重复文本、把整条 result 行拖成无法解析。所以这里读前清空 pending（seen 去重窗口保留，
     * 已经由 tick 入账的行不会重复返回）。
     * @param {string} taskId
     * @returns {Promise<{ taskId: string, events: ReturnType<typeof parseHeadlessTerminalLines> }|null>}
     *   null = 无 launched/paneKey 或终端读失败；events 可能为空数组。
     */
    async pollTaskEvents(taskId) {
      if (typeof taskId !== 'string' || taskId === '') {return null}
      if (typeof host.terminal?.read !== 'function' || typeof store.listEvents !== 'function') {
        return null
      }
      let supported = true
      try {
        supported = host.has ? host.has('terminal.read') : true
      } catch {
        supported = true
      }
      if (!supported) {return null}
      let payload
      try {
        payload = await lastLaunchPayload(taskId)
      } catch {
        return null
      }
      if (!payload?.paneKey) {return null}
      let read
      try {
        read = await host.terminal.read({
          terminalId: String(payload.paneKey),
          maxLines: HEADLESS_READ_MAX_LINES
        })
      } catch {
        return null // 终端可能已被关（收口）；单次读取失败交由调用方按取证失败兜底。
      }
      const state = pollStateFor(taskId, payload.paneKey)
      // 尾部重读：丢弃旧 pending，避免「旧半行 + 新完整行」拼接出重复文本。
      state.pending = ''
      state.pendingLines = 0
      const events = parseHeadlessTerminalLines(read?.lines, state)
      // D84：收口前这次补读同样过锚点判据——尸体会话一旦被写成 headless_result.sessionId，
      // 调度器的 captureHeadlessSessionId 就会把它补成下一轮的锚点（真机 EV 8591 的形状）。
      const guarded = enforceSessionAnchor(events, payload)
      if (guarded.lost !== null) {await auditSessionLost(taskId, payload, state, guarded.lost)}
      if (guarded.displaced !== null)
        {await auditSessionDisplaced(taskId, payload, state, guarded.displaced)}
      return { taskId, events: guarded.events }
    },

    /**
     * B（D22）派发失败探针：派发后窗口内没有 agent 事件，且终端尾部出现 CLI 立即失败特征 →
     * 返回 [{ taskId, paneKey, reason, matched, excerpt }]。只读、不改状态；取证在这里先做完
     * （D21 迁 failed 会关终端，之后就读不到尾部了）。
     * 判定边界：
     * - windowMs ≤ 0 表示观察窗口关闭（D29 运行期开关）：直接返回空，不读终端。
     * - 只列 running 的无头任务；最后一条 launched 带非空 sessionId 的直接跳过（D29：会话已建立）。
     * - launched 之后已出现 headless_output/headless_result/tool_call 的跳过
     *   （agent 确实起来过，不读终端也不误判）。
     * - elapsed 不在 [0, windowMs] 内不读终端（尚未派发完成或已过观察窗口）。
     * - terminal.read 失败只跳过该任务（终端可能已关），绝不因此判定失败。
     * @param {{ nowMs?: number, windowMs?: number }} [opts]
     * @returns {Promise<Array<{ taskId: string, paneKey: string, reason: 'cli_error'|'prompt_returned',
     *   matched: string|null, excerpt: string }>>}
     */
    async pollDispatchFailures({ nowMs = Date.now(), windowMs = DISPATCH_FAILURE_WINDOW_MS } = {}) {
      if (!(windowMs > 0)) {return []}
      if (typeof host.terminal?.read !== 'function' || typeof store.listTasks !== 'function') {
        return []
      }
      let supported = true
      try {
        supported = host.has ? host.has('terminal.read') : true
      } catch {
        supported = true
      }
      if (!supported) {return []}
      let rows
      try {
        rows = await store.listTasks({ status: 'running' })
      } catch {
        return []
      }
      const failures = []
      for (const row of Array.isArray(rows) ? rows : []) {
        if (!row?.id || !isHeadlessAgentKind(row.agentKind)) {continue}
        const events = await readTimeline(row.id)
        if (events === null) {continue}
        const launchIndex = lastLaunchedIndex(events)
        if (launchIndex < 0) {continue}
        const launched = events[launchIndex]
        const paneKey = launched?.payload?.paneKey
        if (typeof paneKey !== 'string' || paneKey === '') {continue}
        const launchedMs = Date.parse(launched?.at)
        if (!Number.isFinite(launchedMs)) {continue}
        const elapsed = nowMs - launchedMs
        if (elapsed < 0 || elapsed > windowMs) {continue}
        // D29：无头 CLI 能报出 sessionId 就说明进程起来了、参数解析过了；此后终端里出现任何
        // 错误字样都不再是派发失败的证据。优先于 sawAgentEvent——它不依赖调度器 tick 的入库时机
        // （tick 默认 5s，派发后头一两个 tick 可能还没有事件行）。
        const sessionId = launched?.payload?.sessionId
        if (typeof sessionId === 'string' && sessionId !== '') {continue}
        const sawAgentEvent = events
          .slice(launchIndex + 1)
          .some((event) => DISPATCH_AGENT_EVENT_KINDS.has(event?.kind))
        if (sawAgentEvent) {continue}
        let read
        try {
          read = await host.terminal.read({
            terminalId: paneKey,
            maxLines: HEADLESS_READ_MAX_LINES
          })
        } catch {
          continue // 终端可能已被关；取证失败不改变判定（不误判）。
        }
        const verdict = classifyDispatchFailure(read?.lines, {
          allowPrompt: elapsed >= DISPATCH_PROMPT_SETTLE_MS
        })
        if (!verdict.failed) {continue}
        failures.push({
          taskId: String(row.id),
          paneKey,
          reason: verdict.reason,
          matched: verdict.matched,
          excerpt: verdict.excerpt
        })
      }
      return failures
    },

    /**
     * TUI 底座的 token 采集（F-303，调度器 tick 调；可选方法，fake runner 可不实现）。
     * 无头那条 result 通道对 TUI 不存在，token 数只在 orca 的 Agent Session History 里：
     * 对 running / wait_review 的**非无头**任务，用时间线 'launched' 的 runId（= workspaceId）
     * 调 `agent.listSessions`，把该 workspace 名下所有会话的 `totalTokens` 求和后返回。
     * 只读、不做差分入账——水位线在 store（`getUsage().tokens` 就是已入账值），归调度器算
     * （见 worker/host/usage.mjs 文件头的口径与取舍）。
     * @returns {Promise<Array<{ taskId: string, tokens: number }>>} tokens 为该 workspace 的累计值
     * @throws {RunnerUsageUnsupportedError} 宿主没有 agent.listSessions（旧宿主 / 未声明
     *   capability history:read）或 store 缺 listTasks：调用方按「这条通道不可用」处理，
     *   而不是瞬态失败重试。单个任务的读取失败（终端已关/历史裁剪/宿主瞬态错）只跳过该任务。
     */
    async pollUsage() {
      if (typeof store.listTasks !== 'function') {
        throw new RunnerUsageUnsupportedError('store 没有 listTasks，无法枚举在跑/待评审的任务')
      }
      if (typeof host.agent?.listSessions !== 'function') {
        throw new RunnerUsageUnsupportedError(
          'host 桥没有 agent.listSessions（需要 worker/host/orca-host.mjs 的包装）'
        )
      }
      let supported = true
      try {
        supported = host.has ? host.has('agent.listSessions') : true
      } catch {
        supported = true // 探测本身坏了就让它试调用，失败按瞬态跳过。
      }
      if (!supported) {
        throw new RunnerUsageUnsupportedError(
          '宿主 host.has("agent.listSessions")=false（需要 host API ≥1.9 与 manifest capability history:read）'
        )
      }
      const rows = await store.listTasks({ status: [...TUI_USAGE_STATUSES] })
      const batches = []
      for (const row of Array.isArray(rows) ? rows : []) {
        if (!row?.id || isHeadlessAgentKind(row.agentKind)) {continue} // 无头走 result 通道。
        let payload
        try {
          payload = await lastLaunchPayload(row.id)
        } catch {
          continue
        }
        const workspaceId =
          typeof payload?.runId === 'string' && payload.runId !== '' ? payload.runId : null
        if (workspaceId === null) {continue} // 没派发过 / launched 未落库：没有可反查的 workspace。
        try {
          const listed = await host.agent.listSessions({
            workspaceId,
            limit: AGENT_SESSION_LIST_LIMIT
          })
          const tokens = sumWorkspaceSessionTokens(listed?.sessions, workspaceId)
          if (tokens > 0) {batches.push({ taskId: String(row.id), tokens })}
        } catch {
          continue // 瞬态失败（含 capability 被拒）留到下轮。
        }
      }
      return batches
    }
  }
}
