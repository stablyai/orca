/**
 * worker → orca 宿主的窄接口（host 桥）：把 `orca.host.call(method, params)` 包成
 * 带 feature 探测（`orca.host.has`）与错误包装的具名方法。纯 .mjs + JSDoc，无运行时依赖。
 *
 * # orca.host 真实 API 面（本文件方法名与参数形状逐条在 orca 源码核实，来源标 file:line）
 *
 * - 调用入口 `orca.host.call(method, params?, options?: { signal? })`：
 *   `src/shared/plugins/workers/plugin-worker-orca-api.ts:22-26`（类型）、`:193-197`（绑定）。
 * - feature 探测 `orca.host.has(method): boolean`（“Whether this host implements method for
 *   workers”，dev 插件额外包含 proposed 方法）：`plugin-worker-orca-api.ts:50`、`:99-100`、
 *   `:128-131`（`pluginHostMethodsFor('worker')`）。
 * - `host.call` 失败抛出的 Error 带 `{ code, retryable, retryAfterMs? }`：
 *   `src/main/plugins/workers/child-runtime/plugin-host-call-errors.ts:9-27`；错误码全集
 *   （invalid_request / invalid_params / unknown_method / capability_denied / not_permitted /
 *   consent_required / rate_limited / unavailable / …）：`src/shared/plugins/frames/plugin-protocol.ts:18-33`。
 * - 能力门禁默认拒绝；未授权时 code 为 `capability_denied`（缺 capability）或 `not_permitted`
 *   （surface/参数不匹配）、`unknown_method`（方法不存在）：
 *   `src/shared/plugins/capabilities/plugin-capability-gate.ts:42-70`。
 *
 * 各 host call 的 params/result（行号为 spec 定义与 params/result schema 所在）：
 *
 * | 本接口方法 | host call | params → result | since / capability / surface | 来源 |
 * | --- | --- | --- | --- | --- |
 * | workspace.list | `workspace.list` | `{ includeStatus?: boolean }` → `{ workspaces: [{ id, kind: 'worktree'\|'folder', name, project?, projectId?, path, branch, hostId, status?: { state: 'working'\|'permission'\|'done'\|'active'\|'inactive', unread, terminalCount, lastActivityAt } }], truncated, statusTruncated? }`（≤500 行） | since 3 / `workspace:read` / worker-only | `src/shared/plugins/workers/plugin-host-api-workspace-methods.ts:43-101`（schema）、`:259-270`（spec）；`includeStatus` 需 host API 1.7，旧宿主以 `invalid_params` 拒绝（`:46-48`） |
 * | workspace.create | `workspace.create` | `{ projectId, hostId?, name?, baseBranch?, agent?, prompt?, setup?: 'skip', open? }`（`prompt` 必须与 `agent` 同给）→ `{ workspaceId, terminalId? }` | since 8 / `workspace:create`（带 `agent` 还需 `agent:launch`）/ worker-only | `src/shared/plugins/workers/plugin-host-api-workspace-create.ts:19-60`（schema）、`:83-95`（spec） |
 * | agent.resume | `agent.resume` | `{ workspaceId, agent, sessionId }` → `{ terminalId, started }` | since 8 / `agent:launch` / worker-only | `plugin-host-api-workspace-create.ts:62-81`（schema）、`:96-106`（spec） |
 * | agent.list | `agents.list` | `{ workspaceId? }`（省略 = 焦点 workspace；`workspaceId` 参数需 host API 1.10，旧宿主 `invalid_params`）→ `{ agents: [{ terminalId, title, agent, state: 'working'\|'blocked'\|'waiting'\|'done', stateStartedAt, sessionId?, task?: { title } }] }`（≤50 行） | since 2 / `agent:read` / 全 surface | `src/shared/plugins/workers/plugin-host-api-panel-methods.ts:37-74`（schema）、`:94-105`（spec） |
 * | terminal.create | `terminal.create` | `{ workspaceId, title?, command? }`（`command` 在 workspace 所属主机的 shell 里执行）→ `{ terminalId }` | since 7 / `terminal:send` / worker-only | `plugin-host-api-workspace-methods.ts:181-189`（schema）、`:304-313`（spec） |
 * | terminal.sendText | `terminal.sendText` | `{ terminalId, text: string(1..4096), enter?: boolean }` → `{ accepted }` | since 0 / `terminal:send` / worker-only | `src/shared/plugins/workers/plugin-host-api.ts:49-55`（schema）、`:133-143`（spec）。注意：没有名为 `terminal.send` 的方法，真实名是 `terminal.sendText` |
 * | terminal.read | `terminal.read` | `{ terminalId, maxLines? (1..2000，默认 200) }` → `{ lines: string[], truncated }`（纯文本、无转义、最新 N 行） | since 3 / `terminal:read` / worker-only | `plugin-host-api-workspace-methods.ts:191-205`（schema）、`:314-323`（spec） |
 * | terminal.close | `terminal.close` | `{ terminalId }` → `{ closed: boolean }`（关掉焦点 workspace 的、或本插件自己开的终端，停掉里面跑的东西；关最后一个 pane 会连带关标签页。别的终端以 `action_failed` 拒绝） | since 7 / `terminal:send` / worker-only | `src/shared/plugins/workers/plugin-host-api-terminal-methods.ts:69-80`（spec） |
 * | agent.listSessions | `agent.listSessions` | `{ workspaceId?, limit? (1..200，默认 50) }` → `{ sessions: [{ sessionId, agent, title, workspaceId: string\|null, hostId, branch, createdAt, updatedAt, messageCount, totalTokens, running }], truncated }`（本机 Agent Session History，新→旧。**只列本机 local 宿主**：SSH / WSL / paired `runtime:` 宿主的 workspace 永不匹配，`workspaceId` 会是 null） | since 9 / `history:read` / worker-only | `src/shared/plugins/workers/plugin-host-api-agent-history.ts:16-60`（schema）、`:62-73`（spec） |
 * | notifications.show | `notifications.show` | `{ title: string(1..120), body?: string(≤1000) }` → `{ delivered }` | since 0 / `notifications:show` / 全 surface | `plugin-host-api.ts:57-61`（schema）、`:144-153`（spec） |
 *
 * 宿主另有 `agent.launch`（`{ workspaceId, agent, prompt? }` → `{ terminalId }`，since 3 /
 * `agent:launch` / worker-only，`plugin-host-api-workspace-methods.ts:212-225,324-334`）：在**既有**
 * workspace 的新终端里起一个**全新** agent 会话。**本接口刻意不包装它**——fleet 的隔离模型是
 * 1 任务 = 1 新 worktree，首次起会话由 `workspace.create{agent,prompt}` 原子完成（宿主内部就是
 * 发 `agent.launch { target: { kind: 'create-worktree' } }`，
 * `plugin-host-workspace-create-bindings.ts:118-127`），续跑由 `agent.resume` 完成，看板与
 * task-actions 都没有「同工作区再开一个会话」这个动作。曾经有过一个没人调用的同名包装，它会让读者
 * 以为存在一条 TUI 起会话的备用通道（F-202 收口，见 `docs/live-completeness-audit.md` §36）。
 * 注意 capability `agent:launch` **仍必须声明**（`orca-plugin.json`）：`workspace.create` 带 `agent`
 * 与 `agent.resume` 都要它，与是否包装 `agent.launch` 无关。
 *
 * 事件（worker 经 `orca.events.on` 订阅，payload 供 observer 的外部事件通道消费）：
 * `agent.status.changed` → `{ workspaceId\|null, workspaceListId?, kind, paneKey, terminalId?,
 * title?, state: 'working'\|'blocked'\|'waiting'\|'done', receivedAt, mainAgent? { state, outcome?,
 * stateStartedAt }, sessionId? }`：`src/shared/plugins/events/plugin-events.ts:60-90`。
 *
 * # orca.storage 结论（worker 侧没有“插件自有目录路径”API）
 *
 * `orca.storage` 只有 JSON KV：`get/set/delete/keys/onDidChange`
 * （`plugin-worker-orca-api.ts:57-63`；值上限 256 KiB / 总量 5 MiB / 1024 键，
 * `src/shared/plugins/workers/plugin-host-api-storage-schemas.ts:17-19`），不暴露文件系统路径，
 * 放不下 SQLite。宿主给 worker 进程的唯一位置锚点是环境变量 `ORCA_USER_DATA_PATH`
 * （worker 环境白名单：`src/main/plugins/workers/parent-process/plugin-worker-env.ts:10-47`，见 `:41`）。
 * 插件私有数据目录的宿主侧布局是 `<userData>/plugins-data/<publisher>.<id>/`
 * （`src/main/plugins/discovery/plugin-discovery.ts:86-88` +
 * `src/main/plugins/storage/plugin-storage-store.ts:16-21`），但 publisher 由安装来源派生，
 * worker 内部拿不到；`fleet-console` 是单段名、不是合法 qualified key（恰好两段才算，
 * `src/shared/plugins/frames/plugin-tab-key.ts:6-12`），因此本插件把 DB 放
 * `<ORCA_USER_DATA_PATH>/plugins-data/fleet-console/`，不会与任何插件的 `<publisher>.<id>` 目录冲突。
 * 结论落在 worker/main.mjs 的 `resolveDbPath()`（可用 `FLEET_CONSOLE_DATA_DIR` 覆盖）。
 */

/**
 * 宿主不支持某方法（`orca.host.has(method) === false`）。
 * 典型原因：Orca 版本低于该方法的 `since`（host API minor 不够）。
 */
export class OrcaHostUnsupportedMethodError extends Error {
  /** @param {string} method @param {{ since?: number, capability?: string|null }} meta */
  constructor(method, meta = {}) {
    // since 0 = host API 1.0 起就有：has=false 时版本提示没有意义（多半是能力/surface 问题）。
    const since = meta.since ? `、host API ≥1.${meta.since}` : ''
    const capability = meta.capability ? `、capability "${meta.capability}"` : ''
    super(
      `orca host 不支持 "${method}"（host.has=false）：需要 worker surface${since}${capability}。` +
        '请升级 Orca 或确认 orca-plugin.json 已声明对应 capability。'
    )
    this.name = 'OrcaHostUnsupportedMethodError'
    this.method = method
  }
}

/** `orca.host.call` 本身失败（含能力门禁拒绝）。尽量保留宿主的 `code`/`retryable`。 */
export class OrcaHostCallError extends Error {
  /**
   * @param {string} method
   * @param {unknown} cause
   */
  constructor(method, cause) {
    const code =
      typeof cause === 'object' && cause !== null && 'code' in cause
        ? String(/** @type {{ code?: unknown }} */ (cause).code)
        : null
    const message = cause instanceof Error ? cause.message : String(cause)
    super(`host call "${method}" 失败${code ? ` [${code}]` : ''}: ${message}`, { cause })
    this.name = 'OrcaHostCallError'
    this.method = method
    if (typeof cause === 'object' && cause !== null) {
      const source = /** @type {Record<string, unknown>} */ (cause)
      if ('code' in source) {
        this.code = source.code
      }
      if ('retryable' in source) {
        this.retryable = source.retryable
      }
      if ('retryAfterMs' in source) {
        this.retryAfterMs = source.retryAfterMs
      }
    }
  }
}

/**
 * 每个包装方法的元数据，用于 feature 探测失败时给出可操作的报错。
 * @type {Record<string, { since?: number, capability?: string|null }>}
 */
const METHOD_META = {
  'workspace.list': { since: 3, capability: 'workspace:read' },
  'workspace.create': { since: 8, capability: 'workspace:create' },
  'agent.resume': { since: 8, capability: 'agent:launch' },
  'agents.list': { since: 2, capability: 'agent:read' },
  'agent.listSessions': { since: 9, capability: 'history:read' },
  'terminal.create': { since: 7, capability: 'terminal:send' },
  'terminal.close': { since: 7, capability: 'terminal:send' },
  'terminal.sendText': { since: 0, capability: 'terminal:send' },
  'terminal.read': { since: 3, capability: 'terminal:read' },
  'notifications.show': { since: 0, capability: 'notifications:show' }
}

/**
 * terminal.sendText 撞「活动 worktree」门时的重试预算与步长（F-730）：宿主的活动 worktree 读数要等
 * `terminal.focus` 的渲染器导航回报，同帧 sendText 必撞门、实测隔 4s 才通过（2026-12-08 T-31/T-34，
 * 立项现证 T-177 隔 1.03s 重发即成）⇒ 4000ms / 400ms = 首发 + 最多 9 次重试（实际等待 ≤3.6s）。
 */
export const SEND_GATE_BUDGET_MS = 4000
export const SEND_GATE_STEP_MS = 400

/**
 * 创建 orca 宿主的窄接口。
 * @param {unknown} orca worker `activate(orca)` 收到的宿主对象（至少要有 `host.call`；
 *   `host.has` 缺失时跳过 feature 探测，直接透传，由宿主侧报 unknown_method）。
 * @param {{ sendGateSleepMs?: (ms: number) => Promise<void> }} [hooks] 仅测试注入的等待替代品（生产不传）。
 * @returns {FleetOrcaHost}
 */
export function createOrcaHost(orca, hooks = {}) {
  const callFn = /** @type {{ host?: { call?: unknown, has?: unknown } }|undefined} */ (orca)?.host
    ?.call
  if (typeof callFn !== 'function') {
    throw new TypeError('createOrcaHost(orca) 需要 orca.host.call（worker 的 activate(orca) 才有）')
  }
  const gateSleep = hooks.sendGateSleepMs ?? ((ms) => new Promise((r) => setTimeout(r, ms)))
  const gateMaxRetries = Math.max(0, Math.ceil(SEND_GATE_BUDGET_MS / SEND_GATE_STEP_MS) - 1)
  const hasFn = /** @type {{ host: { has?: unknown } }} */ (orca.host).has
  /** @type {(method: string) => boolean} */
  const has =
    typeof hasFn === 'function'
      ? (method) => Boolean(/** @type {(method: string) => boolean} */ (hasFn)(method))
      : () => true

  /**
   * feature 探测 + 错误包装后的 host.call。
   * @param {string} method
   * @param {unknown} [params]
   */
  const call = async (method, params) => {
    if (!has(method)) {
      throw new OrcaHostUnsupportedMethodError(method, METHOD_META[method] ?? {})
    }
    try {
      return await /** @type {(method: string, params?: unknown) => Promise<unknown>} */ (callFn)(
        method,
        params
      )
    } catch (cause) {
      throw new OrcaHostCallError(method, cause)
    }
  }

  return {
    /** @param {string} method @returns {boolean} 透传 `orca.host.has`（缺失时恒 true）。 */
    has: (method) => has(method),

    workspace: {
      /**
       * host call `workspace.list`：列出 orca 可达的所有 workspace（本机 / WSL / SSH）。
       * @param {{ includeStatus?: boolean }|undefined} [params] `includeStatus` 需要 host API 1.7，
       *   旧宿主以 invalid_params 拒绝（调用方应捕获后重试不带参数的调用）。
       * @returns {Promise<{ workspaces: Array<{ id: string, kind: 'worktree'|'folder', name: string,
       *   project?: string|null, projectId?: string|null, path: string, branch: string|null,
       *   hostId: string|null, status?: { state: 'working'|'permission'|'done'|'active'|'inactive',
       *   unread: boolean, terminalCount: number, lastActivityAt: number|null } }>,
       *   truncated: boolean, statusTruncated?: boolean }>}
       * 来源：plugin-host-api-workspace-methods.ts:43-101,259-270（since 3 / workspace:read / worker-only）。
       */
      list: (params) => call('workspace.list', params),

      /**
       * host call `workspace.create`：在 Git 项目里建分支 + worktree；带 `agent` 时 setup 跑完后
       * 在新 workspace 里启动该 agent 并发送 `prompt`（另需 capability `agent:launch`）。
       * @param {{ projectId: string, hostId?: string, name?: string, baseBranch?: string,
       *   agent?: string, prompt?: string, setup?: 'skip', open?: boolean }} params
       *   `prompt` 必须与 `agent` 同给；`agent` 须是 orca 认识的 TUI agent 名。
       * @returns {Promise<{ workspaceId: string, terminalId?: string }>}
       * 来源：plugin-host-api-workspace-create.ts:19-60,83-95（since 8 / workspace:create / worker-only）。
       */
      create: (params) => call('workspace.create', params)
    },

    agent: {
      /**
       * host call `agent.resume`：按 sessionId 在 workspace 新终端里续跑会话。
       * @param {{ workspaceId: string, agent: string, sessionId: string }} params
       *   `agent` 必须是支持按会话 id 续跑的 agent（从 transcript 续跑的会被拒）。
       * @returns {Promise<{ terminalId: string, started: boolean }>} `started=false` 表示已有
       *   orca 终端在跑该会话（terminalId 指向它）。
       * 来源：plugin-host-api-workspace-create.ts:62-81,96-106（since 8 / agent:launch / worker-only）。
       */
      resume: (params) => call('agent.resume', params),

      /**
       * host call `agents.list`：agent 状态清单。注意真实方法名是复数 `agents.list`（不存在
       * 单数/别名）。
       * @param {{ workspaceId?: string }|undefined} [params] 省略 = 焦点 workspace；
       *   `workspaceId` 参数需 host API 1.10（1.4.248+），旧宿主 invalid_params。
       * @returns {Promise<{ agents: Array<{ terminalId: string|null, title: string|null,
       *   agent: string|null, state: 'working'|'blocked'|'waiting'|'done', stateStartedAt: number,
       *   sessionId?: string|null, task?: { title: string }|null }> }>}
       * 来源：plugin-host-api-panel-methods.ts:37-74,94-105（since 2 / agent:read / 全 surface）。
       */
      list: (params) => call('agents.list', params),

      /**
       * host call `agent.listSessions`：本机 Agent Session History 里某 workspace 跑过的会话
       * （F-303 TUI token 采集的唯一数据源——TUI 底座没有无头那条 result 事件通道）。
       * 注意与 `agents.list` 的区别：后者是**正在跑**的 agent 终端清单（无 token 数），
       * 前者是**历史**会话清单（带 totalTokens/messageCount/running），方法名单复数不同、
       * capability 也不同（agent:read vs history:read）。
       * @param {{ workspaceId?: string, limit?: number }|undefined} [params]
       *   `limit` 1..200，默认 50（采集用 200 上限，见 worker/host/usage.mjs 的 AGENT_SESSION_LIST_LIMIT）。
       * @returns {Promise<{ sessions: Array<{ sessionId: string, agent: string, title: string,
       *   workspaceId: string|null, hostId: string, branch: string|null, createdAt: number|null,
       *   updatedAt: number, messageCount: number, totalTokens: number, running: boolean }>,
       *   truncated: boolean }>}
       * 来源：plugin-host-api-agent-history.ts:16-60,62-73（since 9 / history:read / worker-only）。
       */
      listSessions: (params) => call('agent.listSessions', params)
    },

    terminal: {
      /**
       * host call `terminal.create`：在 workspace 所属主机的 shell 里开终端并可选执行 `command`
       * （这是无头 CLI 底座的入口：本地 / SSH / WSL 通吃）。
       * @param {{ workspaceId: string, title?: string, command?: string }} params
       * @returns {Promise<{ terminalId: string }>}
       * 来源：plugin-host-api-workspace-methods.ts:181-189,304-313（since 7 / terminal:send / worker-only）。
       */
      create: (params) => call('terminal.create', params),

      /**
       * host call `terminal.sendText`：向指定终端输入文本，可选回车。注意：没有名为
       * `terminal.send` 的 host 方法，真实名是 `terminal.sendText`。
       * **本包装额外做「先把终端切进活动 worktree」**：宿主只允许向**当前活动 worktree** 的终端送字
       * （src/main/plugins/workers/host-api/plugin-host-method-bindings.ts:199-212：先
       * `resolveActiveWorktreeContext()`，再用该 worktree 的终端列表核对 terminalId），而 fleet 的
       * 终端建在后台 worktree（`workspace.create` 的 `open:false`）⇒ 直送必被拒。真机（2026-12-08
       * T-31/T-34）两种拒绝都出现过：`terminal is outside the active worktree`（窗口里有活动
       * worktree，但不是任务那台）与 `no active worktree is available for terminal input`（窗口
       * 当前没有活动 worktree）；先 `terminal.focus {terminalId}` 把窗口切过去、**再等一拍**
       * （focus 是渲染器导航，宿主的活动 worktree 读数要等它回报，实测同帧 sendText 仍撞门、隔
       * 4s 就通过）才送得进去。聚焦本身可能不可用（旧宿主 / headless serve 没窗口）→ 吞掉，让
       * sendText 的失败如实上抛。**重试只在撞门时发生**：宿主那两道门都抛在
       * `services.sendTerminalText`（`:211`）**之前** ⇒ 撞门必是「一个字都没写」，重发不会让 agent
       * 收到两份；宿主一旦**返回**（含 `accepted:false`）就绝不再发第二遍。轮询按
       * `SEND_GATE_STEP_MS` 步进、总时长不超 `SEND_GATE_BUDGET_MS`，耗尽后带上宿主原句与次数上抛。
       * @param {{ terminalId: string, text: string, enter?: boolean }} params
       *   `text` 1..4096 字符；`enter` 默认 false。
       * @returns {Promise<{ accepted: boolean }>}
       * 来源：plugin-host-api.ts:49-55,133-143（since 0 / terminal:send / worker-only）。
       */
      sendText: async (params) => {
        try {
          await call('terminal.focus', { terminalId: params?.terminalId })
        } catch {
          /* 聚焦不可用/失败：不改 sendText 的语义，让它自己报 */
        }
        let retries = 0
        for (;;) {
          try {
            return await call('terminal.sendText', params)
          } catch (err) {
            const message = String(/** @type {{message?: unknown}} */ (err)?.message ?? err)
            if (!/outside the active worktree|no active worktree is available/.test(message)) {
              throw err // 非门错误可能已进写路径：绝不重发，也绝不轮询
            }
            if (retries >= gateMaxRetries) {
              throw new Error(
                `${message}：等待活动 worktree 归属落地用完 ${SEND_GATE_BUDGET_MS}ms 预算` +
                  `（已重试 ${retries} 次，每 ${SEND_GATE_STEP_MS}ms 一次）`,
                { cause: err }
              )
            }
            retries++
            await gateSleep(SEND_GATE_STEP_MS) // 等渲染器把导航落地
          }
        }
      },

      /**
       * host call `terminal.read`：读终端最新输出（纯文本、无转义、最新 N 行、无游标）。
       * @param {{ terminalId: string, maxLines?: number }} params `maxLines` 1..2000，默认 200。
       * @returns {Promise<{ lines: string[], truncated: boolean }>}
       * 来源：plugin-host-api-workspace-methods.ts:191-205,314-323（since 3 / terminal:read / worker-only）。
       */
      read: (params) => call('terminal.read', params),

      /**
       * host call `terminal.close`：关闭本插件自己开的终端（宿主 recordPluginOpenedTerminal 记的那批：
       * `terminal.create` 见 plugin-host-workspace-method-bindings.ts:125、带 `agent` 的
       * `workspace.create` 见 plugin-host-workspace-create-bindings.ts:135、`agent.resume` 见
       * plugin-host-agent-resume-binding.ts:97）或焦点 workspace 的终端，并停掉里面正在跑的东西
       * （本地或 SSH）。runner.cancel（F-204 暂停
       * 终止在跑进程）就是走这里。关不到别人的终端：宿主以 `action_failed` 拒绝，本层包成
       * OrcaHostCallError 上抛，由调用方决定是否吞掉。
       * @param {{ terminalId: string }} params
       * @returns {Promise<{ closed: boolean }>}
       * 来源：plugin-host-api-terminal-methods.ts:69-80（since 7 / terminal:send / worker-only）。
       */
      close: (params) => call('terminal.close', params)
    },

    notifications: {
      /**
       * host call `notifications.show`：桌面通知。
       * @param {{ title: string, body?: string }} params `title` 1..120 字符；`body` ≤1000 字符。
       * @returns {Promise<{ delivered: boolean }>} `delivered=false` = 用户拒绝或窗口隐藏无法询问。
       * 来源：plugin-host-api.ts:57-61,144-153（since 0 / notifications:show / 全 surface）。
       */
      show: (params) => call('notifications.show', params)
    }
  }
}

/**
 * @typedef {ReturnType<typeof createOrcaHost>} FleetOrcaHost
 * 窄接口形状：{ has, workspace: { list, create }, agent: { resume, list, listSessions },
 * terminal: { create, sendText, read, close }, notifications: { show } }。
 */
