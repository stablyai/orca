/**
 * Fleet-console 插件的真实 hook 处理器（F-305 分支/base 规范化 + F-304 工具拒绝 + F-302 回合上限 + F-601 tool_call 事件）。
 *
 * 与 orca 真实 hook API 的对接（证据：orca src/shared/plugins/）：
 * - 事件名是闭集（plugin-hook-contribution.ts PLUGIN_HOOK_NAMES）：本模块只接
 *   'workspace.create.before' 与 'agent.tool.before'，两者都支持 deny（result: denyResultSchema）。
 * - 处理器签名 (payload, next)（plugin-worker-hooks.ts runPluginWorkerHookHandlers）：
 *   放行并修改可变字段 → `return next({ ...event, 改动 })`（链上只采纳 spec.mutable 键并重校验，
 *   workspace.create.before 可变 name/branch/base，agent.tool.before 只可变 input）；
 *   拒绝 → `return { deny: '原因' }`（字符串 1..500，超限视为畸形结果）；
 *   放行不改 → `return next()`；返回 undefined/null 同样放行。
 * - 期限 2000ms（PLUGIN_HOOK_DEFAULT_DEADLINE_MS），超时/抛错默认放行（fail-open）；
 *   manifest 里 onError:'deny' 的钩子 fail-closed——所以 agent.tool.before 内部不吞错。
 * - 钩子是全局的：用户自己在 Orca 里建 workspace、自己开 agent 也走这两条钩子。
 *   因此两个处理器都先做「fleet 边界」判断（worktree 名带 agent- 前缀且能对上任务 /
 *   终端能对上 running 任务的 launched 事件），对不上的一律原样放行。
 *
 * 主会话接线契约：
 *   const hooks = createFleetHookHandlers({ store, scheduler })
 *   for (const [event, handler] of Object.entries(hooks)) orca.hooks.on(event, handler)
 */
import { isHeadlessAgentKind } from '../host/orca-runner.mjs'
import { FLEET_WRAP_UP_DIRECTIVE, FLEET_WRAP_UP_MARKER } from '../../shared/fleet-wrap-up.mjs'

/** 本插件实际处理的 hook 事件（真实事件名，非设计稿命名）。 */
export const FLEET_HOOK_EVENTS = Object.freeze([
  'workspace.create.before',
  'agent.prompt.before',
  'agent.tool.before'
])

/**
 * 收尾指令的两个常量定义点在 `shared/fleet-wrap-up.mjs`（F-742 §2.2：断掉原先
 * `orca-runner → fleet-hooks` 那条反向 import 造成的模块环）。这里再导出，是为了让既有引用方
 * （本目录与 host/scheduler 的三个测试格）一行都不用改。
 */
export { FLEET_WRAP_UP_DIRECTIVE, FLEET_WRAP_UP_MARKER }

/** 宿主对提示词有长度上限（`TERMINAL_INPUT_MAX_BYTES`），逼近上限就不追加，别让整次启动被拒。 */
const FLEET_PROMPT_MAX_BYTES = 32 * 1024

/** F-305：fleet 建的 worktree 名字前缀（scheduler 派发用 worktreeName ?? `agent-${task.id}`）。 */
export const AGENT_WORKTREE_PREFIX = 'agent-'

/**
 * F-305 分支模板。PRD 写的是 agent/<taskId>，但真实机器的分支是 fleet-agent/agent-<taskId>
 * （PR 通道 worker/host/task-actions.mjs 优先取 tasks.branch —— 宿主 workspace.create 的返回值，
 * 只有该字段缺失时才回退到本模板推导，见 D73），
 * 且 workspace.create 不带 branch 时 Orca 用项目自己的前缀推导——为了跨项目稳定，
 * 这里显式给 branch，模板可配置。
 */
export const DEFAULT_BRANCH_TEMPLATE = 'fleet-agent/agent-<taskId>'

/** 模板里代表任务 id 的占位符（全插件唯一一份，改这里即钩子与 PR 通道同时生效）。 */
export const BRANCH_TEMPLATE_PLACEHOLDER = '<taskId>'

/**
 * D73：用任务 id 展开分支模板（钩子规范化与 PR head 回退推导共用同一个展开口径）。
 * 模板里没有占位符时整串当常量；模板或任务 id 为空则返回空串（调用方据此放弃改写，
 * 绝不返回 '…-undefined' 这种看着像真分支的假名字）。
 * @param {unknown} template @param {unknown} taskId @returns {string}
 */
export function applyBranchTemplate(template, taskId) {
  if (typeof template !== 'string' || template.trim() === '') {return ''}
  if (typeof taskId !== 'string' || taskId.trim() === '') {return ''}
  return template.split(BRANCH_TEMPLATE_PLACEHOLDER).join(taskId)
}

/**
 * F-304 默认禁用模式（正则 source，i 标志编译）。只拦「破坏性 git」这一族，覆盖：
 * 强推（`push --force` / `push -f`）、删远端分支（`push --delete` / `-d` / `:ref` / `--prune`）、
 * 删 ref 指针（`update-ref -d`、写空 SHA）、删受保护分支（`branch -d/-D main|master|…`）、
 * 吃掉未提交工作（`clean` 带 f/d/x）、重写历史（`filter-branch` / `filter-repo`）、
 * 丢工作（`reset --hard`）。真机取证见 docs/live-completeness-audit.md §3（D3）。
 *
 * 两条共同边界（都是设计内的，不要「顺手修严」）：
 * - 每条都限定在同一个命令段内（不跨 && / || / ; / | / 换行），避免误杀后面的无关命令；
 *   `--force` 后面的 `(?![-\w])` 是**有意放行 `git push --force-with-lease`**——lease 变体只在
 *   远端与本地预期一致时才覆盖，是 F-403 人工放行链上允许的正常交付动作，不拦。
 * - 匹配对象是 `normalizeDenyScanText()` 归一化后的扫描文本（剥 `git -c k=v` 等全局参数前缀、
 *   展开 shell 包装、把引号内空白打点），所以 `git -c alias.p=push push --force` 与
 *   `bash -c "git push --force"` 能命中，而 `grep -r "git push --force" docs/` 这种
 *   「参数文本里出现危险串」不会误伤。别名/混淆类（`git -c alias.p=push p`、
 *   `echo <b64>|base64 -d|sh`、`python -c "os.system('git push -f')"`）是**已知不可解边界**，
 *   按「不防蓄意混淆」记录在案，不在正则里追。
 * - 默认禁用面只作用于「确实承载命令」的工具（`isCommandTool`：工具名命中命令白名单，或入参
 *   含字符串 `command`）。Edit/Write/Read 这类工具的正文**不参与默认匹配**——不扫正文没有安全
 *   损失：既然本设计已明确不防蓄意混淆，把命令先写进脚本文件再执行本来就拦不住（等价于写入后
 *   `bash script`），正文扫描的安全收益为零，只剩误伤成本（真机 D25：T-72 的 Edit 正文引用
 *   `reset --hard` 就被判 deny，生产库 audit id 1021）。护栏拦的是执行动作，不是文本里出现什么
 *   字。配置侧 `denyPatterns` 是显式加宽，仍按现状对任意工具的入参生效。
 * 两个有意的窄口径：`clean` 只拦带 f/d/x 的簇（同簇含 n 视为干跑放行）；`branch` 只拦删受保护分支
 *   名（agent 删自己的临时分支是正常动作）。`git checkout .` / `git restore .` **有意不在禁用面**：
 *   它是代理中途回退实验的常规工具，且要区分 `-b`/单文件/目录目标得上 shell 级解析，误伤代价高于
 *   收益——真要收紧由配置侧往 `denyPatterns` 追加（模式对归一化文本生效）。
 * @type {readonly string[]}
 */
export const DEFAULT_TOOL_DENY_PATTERNS = Object.freeze([
  'git\\s+push(?:(?!&&|\\|\\||;|\\||\\n).)*--force(?![-\\w])',
  'git\\s+push(?:(?!&&|\\|\\||;|\\||\\n).)*[\\s"\']-f(?![\\w-])',
  'git\\s+push(?:(?!&&|\\|\\||;|\\||\\n).)*(?:--(?:delete|prune)(?![-\\w])|[\\s"\']-[\\w]*d(?![-\\w])|[\\s"\']:(?=\\S))',
  'git\\s+update-ref(?:(?!&&|\\|\\||;|\\||\\n).)*(?:[\\s"\']-d(?![\\w-])|[\\s"\']0{7,}(?![0-9a-f]))',
  'git\\s+branch(?:(?!&&|\\|\\||;|\\||\\n).)*(?:-[\\w]*d|--delete)(?![\\w-])(?:(?!&&|\\|\\||;|\\||\\n).)*[\\s"\'](?:(?:main|master|trunk|develop|stable|prod|production)(?![\\w./-])|(?:release|hotfix|maintenance)[/-])',
  'git\\s+clean(?:(?!&&|\\|\\||;|\\||\\n).)*(?:[\\s"\']-(?![A-Za-z]*n)(?=[A-Za-z]*[fdx])[A-Za-z]+(?![\\w-])|--force(?![-\\w]))',
  'git\\s+(?:filter-branch|filter-repo)(?![-\\w])',
  'git\\s+reset(?:(?!&&|\\|\\||;|\\||\\n).)*--hard(?![-\\w])'
])

/**
 * 拒绝理由的硬约束：宿主 schema 只收 1..500 字符（超限视为畸形结果 → 整条钩子失败）。
 * 模式原文可能很长，所以按预算截断标签，保证 F-304 的 deny 永远合法且仍点名命中模式。
 */
const DENY_REASON_MAX_CHARS = 500
const DENY_REASON_HEAD = 'fleet-console 工具护栏（F-304）已拒绝：命令命中禁用模式「'
const DENY_REASON_TAIL =
  '」。禁用面是所有破坏性 git：强推（push --force/-f）、删远端分支（push --delete/-d/:ref/--prune）、' +
  '删 ref 与受保护分支（update-ref -d、branch -D main/master/…）、清掉未提交工作（git clean -f/-d/-x）、' +
  '重写历史（filter-branch）、丢工作（reset --hard）。fleet 代理一律不许执行；如确需，请人工接管终端执行。'

/**
 * F-304 归一化的边界常量（纯字符串判定，零 I/O）。
 * - SEGMENT_BREAKS：引号外的命令分隔符，比模式里的段守卫更宽（括号/反引号/重定向也算边界），
 *   这样 `$(git push -f)`、`` `git clean -fdx` `` 都能独立成段。
 * - SHELL_WRAPPERS + SHELL_COMMAND_FLAGS：真机会送 `bash -c "git push --force"` /
 *   `pwsh -Command "git push -f"` / `cmd /c ...`，把引号载荷当命令文本递归扫（≤3 层）。
 * - EXEC_PREFIXES：`sudo/env/nohup/time/xargs/timeout` 这类前缀，跳过后再看命令词。
 * 参数文本（非包装器的引号内容）不参与「命令位」匹配——这是 `grep -r "git push --force" docs/`
 * 不被误伤的关键，也是 base64/脚本语言 -c 载荷（python/node）覆盖不到的原因（见上方边界说明）。
 */
const SEGMENT_BREAKS = '\n\r;|&<>()`'
const ENV_ASSIGN_TOKEN = /^[A-Za-z_][A-Za-z0-9_]*=/
const SCAN_MAX_DEPTH = 3
/** 归一化也是 O(n)：配置侧加宽后任意工具入参（Write 正文可达 MB 级）都会序列化，钩子只有 2s，截断再扫。 */
const DENY_SCAN_MAX_CHARS = 100_000
const SHELL_WRAPPERS = new Set([
  'bash',
  'sh',
  'dash',
  'zsh',
  'ksh',
  'fish',
  'csh',
  'tcsh',
  'pwsh',
  'powershell',
  'cmd'
])
const SHELL_COMMAND_FLAGS = new Set(['-c', '-lc', '-xc', '-exc', '/c', '/command', '-command'])
const EXEC_PREFIXES = new Set([
  'env',
  'sudo',
  'doas',
  'nohup',
  'exec',
  'time',
  'xargs',
  'timeout',
  'watch',
  'nice',
  'stdbuf',
  'setsid',
  'busybox'
])
const GIT_GLOBAL_VALUE_FLAGS = new Set([
  '-c',
  '-C',
  '--git-dir',
  '--work-tree',
  '--namespace',
  '--super-prefix'
])
const GIT_GLOBAL_BOOL_FLAGS = new Set([
  '--no-pager',
  '--paginate',
  '-p',
  '--bare',
  '--literal-pathspecs',
  '--no-literal-pathspecs',
  '--end-of-options',
  '--exec-path',
  '--html-path',
  '--man-path',
  '--info-path',
  '--list-opts',
  '--version',
  '--help'
])

/** @param {string} value @returns {string} 命令词（去路径、去 .exe、转小写）。 */
function commandWord(value) {
  const base = String(value).toLowerCase().split(/[\\/]/).pop() ?? ''
  return base.endsWith('.exe') ? base.slice(0, -4) : base
}

/**
 * 引号感知地把命令文本切成「段 × token」：token 带两份形态——
 * `value` 去引号（判命令词、取 shell 载荷用），`masked` 保留引号但把**引号内的空白**换成 `.`
 * （参数里出现的 `git push --force` 因此不构成命令位，而 `git push "--force"` 仍命中）。
 * @param {string} text
 * @returns {Array<Array<{ value: string, masked: string }>>}
 */
function lexShellText(text) {
  /** @type {Array<Array<{ value: string, masked: string }>>} */
  const segments = []
  /** @type {Array<{ value: string, masked: string }>} */
  let current = []
  let value = ''
  let masked = ''
  let hasToken = false
  const closeToken = () => {
    if (!hasToken) {return}
    current.push({ value, masked })
    value = ''
    masked = ''
    hasToken = false
  }
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (/\s/.test(ch)) {
      closeToken()
      continue
    }
    if (SEGMENT_BREAKS.includes(ch)) {
      closeToken()
      if (current.length !== 0) {
        segments.push(current)
        current = []
      }
      continue
    }
    if (ch === '"' || ch === "'") {
      hasToken = true
      masked += ch
      i += 1
      while (i < text.length && text[i] !== ch) {
        const inner = text[i]
        value += inner
        masked += /\s/.test(inner) ? '.' : inner
        i += 1
      }
      masked += ch
      continue // for 的 i++ 跳过收尾引号
    }
    if (ch === '\\' && i + 1 < text.length) {
      hasToken = true
      value += text[i + 1]
      masked += text[i + 1]
      i += 1
      continue
    }
    hasToken = true
    value += ch
    masked += ch
  }
  closeToken()
  if (current.length !== 0) {segments.push(current)}
  return segments
}

/** 段内剥掉 `git` 的全局参数（`-c k=v`、`-C dir`、`--no-pager`、连写 `-ck=v`），使 `git <子命令>` 紧邻。 */
function gitScanLine(tokens) {
  let i = 1
  while (i < tokens.length) {
    const value = tokens[i].value
    const lower = value.toLowerCase()
    const head = lower.split('=')[0]
    if (GIT_GLOBAL_VALUE_FLAGS.has(head)) {
      i += lower.includes('=') ? 1 : 2
      continue
    }
    if (GIT_GLOBAL_BOOL_FLAGS.has(lower)) {
      i += 1
      continue
    }
    if (/^-[Cc][^\s=]+/.test(value)) {
      i += 1 // 连写：git -calias.p=push push --force
      continue
    }
    break
  }
  return ['git', ...tokens.slice(i).map((t) => t.masked)].join(' ')
}

/** @param {Array<{value:string}>} tokens @param {number} from @returns {number} shell 载荷旗标位置，没有 -1 */
function findShellPayloadFlag(tokens, from) {
  for (let i = from + 1; i < tokens.length; i += 1) {
    const flag = tokens[i].value.toLowerCase()
    if (SHELL_COMMAND_FLAGS.has(flag)) {return i}
  }
  return -1
}

/**
 * 单段归一化：跳过 env 赋值与 exec 前缀 → 命中 `git` 就剥全局参数输出规范行；
 * 命中 shell 包装就递归扫引号载荷；其余命令按 masked 原样输出（自定义非 git 模式仍可命中）。
 * @param {Array<{value:string, masked:string}>} tokens
 * @param {number} depth
 * @param {string[]} out
 */
function collectSegment(tokens, depth, out) {
  let i = 0
  while (i < tokens.length) {
    const word = commandWord(tokens[i].value)
    if (ENV_ASSIGN_TOKEN.test(tokens[i].value)) {
      i += 1
      continue
    }
    if (EXEC_PREFIXES.has(word)) {
      i += 1
      continue
    }
    if (SHELL_WRAPPERS.has(word)) {
      const flagAt = findShellPayloadFlag(tokens, i)
      if (flagAt === -1) {
        i += 1
        continue
      }
      const payload = tokens[flagAt + 1]
      if (payload && depth < SCAN_MAX_DEPTH) {collectText(payload.value, depth + 1, out)}
      const rest = tokens.slice(flagAt + 2)
      if (rest.length === 0) {return}
      // 载荷之后的残余 token：还在深度预算里就继续归一化，否则原样输出（递归有界，2s 期限内）
      if (depth < SCAN_MAX_DEPTH) {collectSegment(rest, depth + 1, out)}
      else {out.push(rest.map((t) => t.masked).join(' '))}
      return
    }
    break
  }
  if (i < tokens.length && commandWord(tokens[i].value) === 'git') {
    out.push(gitScanLine(tokens.slice(i)))
    return
  }
  out.push(tokens.map((t) => t.masked).join(' '))
}

/** @param {string} text @param {number} depth @param {string[]} out */
function collectText(text, depth, out) {
  for (const tokens of lexShellText(text)) {
    if (tokens.length !== 0) {collectSegment(tokens, depth, out)}
  }
}

/**
 * F-304：把工具入参文本归一化成「每行一个候选命令」的扫描文本（纯函数，零 I/O）。
 * 见 `DEFAULT_TOOL_DENY_PATTERNS` 的边界说明：剥 env 前缀与 exec 包装、剥 `git -c k=v` 类全局参数、
 * 展开 shell `-c` 载荷、引号内空白打点。归一化只服务匹配，不改工具真正执行的命令。
 * @param {string} text
 * @returns {string}
 */
export function normalizeDenyScanText(text) {
  if (typeof text !== 'string' || text === '') {return ''}
  const bounded = text.length > DENY_SCAN_MAX_CHARS ? text.slice(0, DENY_SCAN_MAX_CHARS) : text
  /** @type {string[]} */
  const lines = []
  collectText(bounded, 0, lines)
  const joined = lines.join('\n')
  // 输出同样封顶（打点等长，封顶只是给「归一化后反而变长」的畸形入参保个上界）
  return joined.length > DENY_SCAN_MAX_CHARS ? joined.slice(0, DENY_SCAN_MAX_CHARS) : joined
}

/** 拒绝理由（≤500 字符，点名命中模式，模式过长时截断标签而不是越界）。@param {string} pattern @returns {string} */
function denyReason(pattern) {
  const budget = DENY_REASON_MAX_CHARS - DENY_REASON_HEAD.length - DENY_REASON_TAIL.length
  const label = pattern.length > budget ? `${pattern.slice(0, Math.max(0, budget - 1))}…` : pattern
  return `${DENY_REASON_HEAD}${label}${DENY_REASON_TAIL}`
}

/** @param {{ branchTemplate?: string, denyPatterns?: readonly string[] }} [overrides] */
export function resolveFleetHookConfig(overrides = {}) {
  const input = overrides !== null && typeof overrides === 'object' ? overrides : {}
  return {
    branchTemplate:
      typeof input.branchTemplate === 'string' && input.branchTemplate !== ''
        ? input.branchTemplate
        : DEFAULT_BRANCH_TEMPLATE,
    denyPatterns: Array.isArray(input.denyPatterns)
      ? input.denyPatterns
      : DEFAULT_TOOL_DENY_PATTERNS
  }
}

/**
 * 编译禁用模式（忽略编译失败的条目而不是整体失败：坏一条不该让护栏全瘫）。
 * @param {readonly string[]|undefined} sources
 * @returns {RegExp[]}
 */
export function compileDenyPatterns(sources) {
  const list = Array.isArray(sources) ? sources : []
  const compiled = []
  for (const source of list) {
    if (typeof source !== 'string' || source === '') {continue}
    try {
      compiled.push(new RegExp(source, 'i'))
    } catch {
      // 非法正则：跳过该条
    }
  }
  return compiled
}

/**
 * F-304：命令文本是否命中禁用模式。
 * @param {readonly string[]|readonly RegExp[]} patterns 原始 source 列表或已编译列表
 * @param {string} text
 * @returns {string|null} 命中的模式 source（用于拒绝理由），未命中 null
 */
export function firstDenyMatch(patterns, text) {
  if (typeof text !== 'string' || text === '') {return null}
  for (const pattern of Array.isArray(patterns) ? patterns : []) {
    if (pattern instanceof RegExp) {
      if (pattern.test(text)) {return pattern.source}
      continue
    }
    if (typeof pattern !== 'string' || pattern === '') {continue}
    const regex = safeCompile(pattern)
    if (regex !== null && regex.test(text)) {return pattern}
  }
  return null
}

/** @param {string} source @returns {RegExp|null} */
function safeCompile(source) {
  try {
    return new RegExp(source, 'i')
  } catch {
    return null
  }
}

/**
 * 从工具入参提取要扫描的命令文本（防御性：Claude Code 是 { command }，其它形状兜底整体序列化）。
 * 调用方先过 `isCommandTool`：默认禁用面不扫文件正文；配置侧加宽时才对任意工具调用本函数。
 * 嵌套形状（`{tool_input:{command}}` / `{arguments:{command}}` / `{params:{command}}`）先挖出来，
 * 否则只能落到 JSON 序列化——那层文本的引号内空白会被 `normalizeDenyScanText` 打点（防误伤），
 * 嵌套的命令串就会漏检。JSON 兜底仍然保留，只是当「文本」看，不再当「命令位」看。
 * @param {unknown} input
 * @returns {string}
 */
export function toolCommandText(input) {
  if (typeof input === 'string') {return input}
  if (input && typeof input === 'object') {
    const record = /** @type {Record<string, unknown>} */ (input)
    for (const key of ['command', 'cmd', 'script']) {
      if (typeof record[key] === 'string') {return /** @type {string} */ (record[key])}
    }
    for (const key of ['tool_input', 'arguments', 'params', 'parameters', 'input']) {
      const nested = record[key]
      if (
        nested &&
        typeof nested === 'object' &&
        typeof (/** @type {{command?: unknown}} */ (nested).command) === 'string'
      ) {
        return /** @type {string} */ (/** @type {{command: string}} */ (nested).command)
      }
    }
  }
  try {
    return JSON.stringify(input) ?? ''
  } catch {
    return String(input)
  }
}

/**
 * 命令工具白名单（小写）。未知名字不是问题：只要入参里有字符串 `command` 仍会按命令工具扫。
 * 白名单只覆盖「工具名本身就声明了执行语义」的已知宿主/CLI 别名。
 */
const COMMAND_TOOL_NAMES = new Set([
  'bash',
  'shell',
  'terminal',
  'run_command',
  'execute_command',
  'runcommand',
  'execcommand'
])

/**
 * D25：默认禁用面只对「确实承载命令」的工具生效，Edit/Write 等文件工具的正文永不参与默认匹配。
 * 判定：工具名命中 `COMMAND_TOOL_NAMES`，或入参（含 `tool_input`/`arguments` 等嵌套形状）里
 * 存在字符串 `command`。两者都不满足 → 不是命令工具，跳过默认禁用面扫描（记账照常）。
 * @param {string} toolName
 * @param {unknown} input
 * @returns {boolean}
 */
export function isCommandTool(toolName, input) {
  if (typeof toolName === 'string' && COMMAND_TOOL_NAMES.has(toolName.toLowerCase())) {return true}
  if (!isRecord(input)) {return false}
  if (typeof input.command === 'string') {return true}
  for (const key of ['tool_input', 'arguments', 'params', 'parameters', 'input']) {
    const nested = input[key]
    if (
      nested &&
      typeof nested === 'object' &&
      typeof (/** @type {{command?: unknown}} */ (nested).command) === 'string'
    )
      {return true}
  }
  return false
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 尽力而为：记账类调用失败不影响主决策。@param {() => Promise<unknown>|undefined} work */
async function safeBookkeeping(work) {
  try {
    await work?.()
  } catch {
    // 审计/干预记录是尽力而为
  }
}

/**
 * @param {import('../shared/fleet-store-contract.mjs').FleetStore|undefined} store
 * @returns {Promise<Array<Record<string, unknown>>>}
 */
async function listRows(store, filter) {
  if (!store || typeof store.listTasks !== 'function') {return []}
  const rows = await store.listTasks(filter)
  return Array.isArray(rows) ? rows : []
}

/**
 * 构造 fleet 的 hook 处理器表：真实 hook 事件名 → 处理器。所有依赖可选守卫，缺了就退化为放行。
 * 每次调用持有自己的闭包配置（多次调用互不串扰）。
 * @param {{ store?: import('../shared/fleet-store-contract.mjs').FleetStore, scheduler?: unknown,
 *     config?: { branchTemplate?: string, denyPatterns?: readonly string[] } }} [deps]
 * @returns {Record<'workspace.create.before'|'agent.tool.before', (event: unknown, next: (event?: unknown) => unknown) => Promise<unknown>>}
 */
export function createFleetHookHandlers(deps = {}) {
  const input = isRecord(deps) ? deps : {}
  const store = input.store
  // scheduler 目前无需被钩子回调（熔断 F-306 在 scheduler 侧自查）；保留在依赖里是为了
  // 主会话统一接线，也为后续「拒绝时通知 scheduler」留扩展点。
  const branchTemplate = resolveFleetHookConfig(
    isRecord(input.config) ? input.config : {}
  ).branchTemplate
  // 配置侧 denyPatterns 是显式加宽：对任意工具生效，不随默认面收窄（D25）。
  const customDenyPatterns = Array.isArray(input.config?.denyPatterns)
  const denyPatterns = customDenyPatterns ? input.config.denyPatterns : DEFAULT_TOOL_DENY_PATTERNS

  /**
   * F-305：worktree 名 → fleet 任务（agent-<taskId> 或对上 worktreeName）。找不到返回 null。
   * @param {string} name
   */
  async function findTaskByWorktreeName(name) {
    const candidateId = name.slice(AGENT_WORKTREE_PREFIX.length)
    const rows = await listRows(store, {})
    for (const row of rows) {
      if (!isRecord(row)) {continue}
      if (candidateId !== '' && row.id === candidateId) {return row}
      if (row.worktreeName === name) {return row}
    }
    return null
  }

  /**
   * WP3.2：提示词文本 → 尚未收口的 fleet 任务。只在 `queued` / `running` 里找（派发中的首轮），
   * 多条命中取 `updatedAt` 最新的一条（同提示词并发建任务时取最近动过的那条，宁可错加一次收尾
   * 指令，也不要把别人的提示词改掉——人工提示词宿主本来就不送钩子）。
   * @param {string} prompt
   * @returns {Promise<Record<string, unknown>|null>}
   */
  async function findTaskByDispatchPrompt(prompt) {
    const rows = await listRows(store, {})
    /** @type {Record<string, unknown>|null} */
    let hit = null
    for (const row of rows) {
      if (!isRecord(row) || typeof row.id !== 'string') {continue}
      if (row.status !== 'queued' && row.status !== 'running') {continue}
      const own = typeof row.prompt === 'string' ? row.prompt : ''
      if (own === '') {continue}
      if (!(own === prompt || prompt.startsWith(own))) {continue}
      if (!hit || String(row.updatedAt ?? '') >= String(hit.updatedAt ?? '')) {hit = row}
    }
    return hit
  }

  /**
   * F-302/F-304：terminalId（或 workspaceId）→ running 的 fleet 任务，通过最近一条 launched
   * 事件的 paneKey/runId 对上。对不上说明是用户自己的终端，不干预。
   * 顺带带出该 launched 事件的 runId（F-601 的 tool_call 事件要按 run 归属）。
   * （不做缓存：命中后仍需任务行的 maxTurns/agentKind，一次 listTasks+listEvents 足够快，
   * 且保证读到最新上限与任务状态。）
   * @param {{ terminalId?: unknown, workspaceId?: unknown }} event
   * @returns {Promise<{ row: Record<string, unknown>, runId: string|null }|null>}
   */
  async function resolveRunningTask(event) {
    const terminalId = typeof event.terminalId === 'string' ? event.terminalId : ''
    const workspaceId = typeof event.workspaceId === 'string' ? event.workspaceId : ''
    if (terminalId === '' && workspaceId === '') {return null}
    if (!store || typeof store.listEvents !== 'function') {return null}
    const rows = await listRows(store, { status: 'running' })
    for (const row of rows) {
      if (!isRecord(row) || typeof row.id !== 'string') {continue}
      const events = await store.listEvents(row.id)
      if (!Array.isArray(events)) {continue}
      for (let i = events.length - 1; i >= 0; i -= 1) {
        const entry = events[i]
        if (!isRecord(entry) || entry.kind !== 'launched') {continue}
        const payload = isRecord(entry.payload) ? entry.payload : {}
        const runId =
          typeof entry.runId === 'string'
            ? entry.runId
            : typeof payload.runId === 'string'
              ? payload.runId
              : null
        if (terminalId !== '' && payload.paneKey === terminalId) {return { row, runId }}
        if (terminalId === '' && workspaceId !== '' && payload.runId === workspaceId)
          {return { row, runId }}
        break
      }
    }
    return null
  }

  /**
   * F-305：workspace.create.before —— fleet 建的 worktree（名字带 agent- 前缀且对上任务）
   * 规范化 branch=模板（默认 fleet-agent/agent-<taskId>）、base=任务 base；其余（用户自建、
   * folder、对不上任务的 agent- 名字）原样放行。纯决策：除 store 读外无 I/O，远低于 2s 期限。
   * 注意：本钩子在 manifest 未声明 onError，走默认 fail-open（链上抛错按放行处理）。
   * @param {unknown} event
   * @param {(event?: unknown) => unknown} next
   */
  async function handleWorkspaceCreateBefore(event, next) {
    if (!isRecord(event) || event.kind !== 'worktree') {return next()}
    const name = typeof event.name === 'string' ? event.name : ''
    if (!name.startsWith(AGENT_WORKTREE_PREFIX)) {return next()}
    const task = await findTaskByWorktreeName(name)
    if (!task) {return next()}
    const taskId = typeof task.id === 'string' ? task.id : name.slice(AGENT_WORKTREE_PREFIX.length)
    const desiredBranch = applyBranchTemplate(branchTemplate, taskId)
    const taskBase = typeof task.base === 'string' && task.base !== '' ? task.base : undefined
    /** @type {Record<string, unknown>} */
    const changes = {}
    if (desiredBranch !== '' && event.branch !== desiredBranch) {changes.branch = desiredBranch}
    if (taskBase !== undefined && event.base !== taskBase) {changes.base = taskBase}
    if (Object.keys(changes).length === 0) {return next()}
    return next({ ...event, ...changes })
  }

  /**
   * F-304 + F-302：agent.tool.before —— 先 F-304 禁用模式拒绝（任何 kind 的 fleet 任务），
   * 再 F-302 回合上限（TUI 用 tool-call 计数；无头 kind 走 result num_turns，这里跳过避免双计）。
   * 未对上 running fleet 任务的调用（用户自己的 agent）原样放行。
   * 错误不吞：manifest 声明 onError:'deny'，链上 fail-closed。
   * @param {unknown} event
   * @param {(event?: unknown) => unknown} next
   */
  async function handleAgentToolBefore(event, next) {
    if (!isRecord(event)) {return next()}
    const match = await resolveRunningTask(event)
    if (!match) {return next()}
    const task = match.row
    const taskId = typeof task.id === 'string' ? task.id : ''
    const toolName = typeof event.tool === 'string' ? event.tool : ''
    // 无头底座（qoder-cli）的调用与用量从 terminal.read 的 stream-json 事件流记账（F-203/F-302/F-601），
    // 钩子侧再写一份就是双计，所以 tool_call 事件与回合计数都只对 TUI 底座生效。
    const agentKind = typeof task.agentKind === 'string' ? task.agentKind : ''
    const headless = isHeadlessAgentKind(agentKind)

    // F-601：TUI 底座没有事件流，agent.tool.before 是它唯一的工具调用数据源，
    // 所以每条命中 fleet 任务的调用都归一化成 tool_call 事件（按 run 归属，可被 fleet.why 收窄）。
    // 记账失败绝不影响护栏决策，且必须在 2s 期限内：一次 appendEvent 是单条 INSERT。
    if (!headless) {
      await safeBookkeeping(() =>
        taskId === ''
          ? undefined
          : store.appendEvent?.(taskId, 'tool_call', { tool: toolName }, { runId: match.runId })
      )
    }

    // F-304：破坏性 git 操作直接拒绝（deny 理由 ≤500 字符，任何 kind 的 fleet 任务都拦）。
    // 默认禁用面只扫「命令工具」（D25）：Edit/Write 的正文不是命令位，扫正文只会把文档/测试里的
    // 危险字面量当命令误杀。配置侧 denyPatterns 是显式加宽，对任意工具生效。
    // 归一化（剥 env 前缀 / exec 包装 / `git -c k=v` 全局参数，展开 shell `-c` 载荷，引号内空白
    // 打点）是纯字符串处理，不引入 I/O，仍在 2s 期限内。
    const shouldScan = customDenyPatterns || isCommandTool(toolName, event.input)
    const matched = shouldScan
      ? firstDenyMatch(denyPatterns, normalizeDenyScanText(toolCommandText(event.input)))
      : null
    if (matched !== null) {
      // 拒绝必须留痕：否则护栏拦了什么只能靠猜（审计存完整模式，理由里可能截断）。
      await safeBookkeeping(() =>
        store.appendAudit?.('tool_deny', { taskId, tool: toolName, pattern: matched })
      )
      return { deny: denyReason(matched) }
    }

    // F-302：无头底座的回合数从 result 事件的 num_turns 精确记账，这里跳过（避免双计）。
    if (headless) {return next()}

    const maxTurns =
      typeof task.maxTurns === 'number' && Number.isFinite(task.maxTurns) && task.maxTurns > 0
        ? task.maxTurns
        : null
    if (maxTurns === null) {return next()}
    if (
      taskId === '' ||
      typeof store.getUsage !== 'function' ||
      typeof store.updateUsage !== 'function'
    ) {
      return next()
    }
    const usage = await store.getUsage(taskId)
    const used =
      usage && typeof usage.turns === 'number' && Number.isFinite(usage.turns) ? usage.turns : 0
    if (used >= maxTurns) {
      // 到顶：拒绝（Claude Code 会看到理由）并转人工。记账尽力而为，失败不影响拒绝。
      await safeBookkeeping(() =>
        store.recordIntervention?.(taskId, 'needs_you', {
          reason: 'turn_limit',
          turns: used,
          maxTurns,
          tool: typeof event.tool === 'string' ? event.tool : ''
        })
      )
      await safeBookkeeping(() =>
        store.appendAudit?.('turn_limit_deny', { taskId, turns: used, maxTurns })
      )
      return {
        deny: `fleet-console 回合上限（F-302）已拒绝：任务 ${taskId} 工具调用已计 ${used} 次，达到上限 ${maxTurns}。请人工介入（续跑、调整上限或直接收尾）。`
      }
    }
    // 没到顶：计一次（store.updateUsage 累加；null 字段不清零，所以只传 turns）。
    await store.updateUsage(taskId, { turns: 1 })
    return next()
  }

  /**
   * WP3.2 的 `agent.prompt.before`：给 fleet 派发出去的提示词追加收尾指令（F-401/F-402 依赖分支上
   * 有提交）。payload 只有 `{agent, terminalId, prompt, inputKind}`——没有 workspaceId，而 `launch`
   * 时插件时间线里还没有 `launched` 事件（run 元数据要等 workspace.create 返回才写），所以只能按
   * 提示词文本对任务：宿主送的就是 `tasks.prompt` 原文。inputKind 三档都接：实机测到 fleet 的
   * terminal.sendText 派发落 `driving`（插件代人工发送），`launch` 是启动命令自带提示词，
   * `orchestration` 是宿主自己的编排派发——人工敲的提示词宿主根本不送钩子（spec 明说）。
   * @param {unknown} event
   * @param {(event?: unknown) => unknown} next
   */
  async function handleAgentPromptBefore(event, next) {
    if (!isRecord(event)) {return next()}
    const prompt = typeof event.prompt === 'string' ? event.prompt : ''
    if (prompt === '' || prompt.includes(FLEET_WRAP_UP_MARKER)) {return next()}
    if (prompt.length + FLEET_WRAP_UP_DIRECTIVE.length > FLEET_PROMPT_MAX_BYTES) {return next()}
    const task = await findTaskByDispatchPrompt(prompt)
    if (!task) {return next()}
    const taskId = typeof task.id === 'string' ? task.id : ''
    const inputKind = typeof event.inputKind === 'string' ? event.inputKind : ''
    const sent = prompt + FLEET_WRAP_UP_DIRECTIVE
    await safeBookkeeping(() =>
      taskId === ''
        ? undefined
        : store.appendAudit?.('prompt.wrap_up', {
            taskId,
            // promptLength 保留原文长度（历史字段，既有读取方还在用）；rawLength/sentLength 才是
            // 「原文多长 / 实际发出去多长」，只记前者会让「已注入」在审计里看着像没注入（D9）。
            promptLength: prompt.length,
            rawLength: prompt.length,
            sentLength: sent.length,
            inputKind
          })
    )
    return next({ ...event, prompt: sent })
  }

  return {
    'workspace.create.before': handleWorkspaceCreateBefore,
    'agent.prompt.before': handleAgentPromptBefore,
    'agent.tool.before': handleAgentToolBefore
  }
}
