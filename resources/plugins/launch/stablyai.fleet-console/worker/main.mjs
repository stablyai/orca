/**
 * worker 入口：把 host 桥、store、observer、panels 桥与（可选的）scheduler 接线。
 *
 * M1（派发闭环）：fleet.createTask / fleet.action 由 worker/host/task-actions.mjs 实现（校验 +
 * store 状态机 + audit/intervention + 推快照），真实派发仍是 scheduler tick 认领 queued 后经
 * runner（workspace.create 带 agent+prompt，宿主内部再路由到 agent 终端）完成；agent.status.changed 事件按时间线
 * 'launched' 的 paneKey/workspaceId 反查 taskId，同时喂 observer（unseen）与
 * scheduler.handleAgentEvent（AGENT_EVENT_MAP 状态映射）。
 *
 * M2 wave2（评审与追溯，PRD F-206/F-401/F-402/F-503/F-602）：
 * - fleet.diff：worker/host/git-diff.mjs 在任务 worktree 跑 `git diff <base>...HEAD` 分页返回
 *   （每页 ≤64KiB、页数有防御上限、失败返回 { error } 不抛）；
 * - fleet.why：决策链 = 任务时间线 + store.listAudits 读通道（SQLite 版按 { taskId } 过滤，
 *   缺省时只有时间线），新→旧 ≤100 条（buildWhyChain）；入参可选 runId，把时间线收窄到该
 *   run 的事件（F-601 事件可按 run 查询；audit 表无 run 归属，仍按任务全量）。
 * - action 'focus'：task-actions 的视图动作，host 经 withTerminalFocus 适配出 terminal.focus
 *   （orca-host.mjs 窄接口未包装该 host call，由接线层补，不改 orca-host.mjs）；
 * - F-206：forwardAgentEvent 把 agent.status.changed 的 sessionId 追加进任务时间线
 *   'launched' 事件（orca-runner.resume 的答复续跑读最后一条 'launched'）。
 *
 * M3 wave3（展示面，PRD F-505/F-506/F-507/F-405）：worker/surface/* 四模块在 activate 尾部
 * 装配——observer 的 post 与 fleet.snapshot 读路径共同喂 reflect（状态栏节流 + 通知去重，
 * 全链吞错）；fleet.command 请求面与 orca.commands.register 共用 commands.mjs 的同一批
 * handler。保活/重放语义见 worker/surface/status-bar.mjs 文件头。
 *
 * 并行开发约定（M0）：
 * - worker/store/fleet-store.mjs（导出 createFleetStore(dbPath)）与
 *   worker/scheduler/fleet-scheduler.mjs（导出 createFleetScheduler({ store, runner, clock, config })，
 *   runner 为 worker/scheduler/runner-contract.mjs 的 RunnerPort，由 worker/host/orca-runner.mjs 实现）
 *   由另一 agent 并行编写。两者都用动态 import + 降级路径：模块缺失/打开失败时 worker 照常起——
 *   store 退化为内存实现（本文件底部），scheduler 直接跳过 tick 并把原因记入 audit。
 * - store 位置：orca.storage 只有 JSON KV（plugin-worker-orca-api.ts:57-63），没有“插件自有
 *   目录路径”API；宿主给 worker 的唯一位置锚点是环境变量 ORCA_USER_DATA_PATH
 *   （plugin-worker-env.ts:41）。插件私有数据目录在宿主侧是
 *   `<userData>/plugins-data/<publisher>.<id>/`（plugin-discovery.ts:86-88 +
 *   plugin-storage-store.ts:16-21），但 publisher 由安装来源派生、worker 内部拿不到；而
 *   `fleet-console` 是单段名、不是合法 qualified key（恰好 `publisher.id` 两段才算，
 *   plugin-tab-key.ts:6-12），不会与任何插件的 `<publisher>.<id>` 目录冲突，所以 DB 落在
 *   `<ORCA_USER_DATA_PATH>/plugins-data/fleet-console/fleet.db`，可用 FLEET_CONSOLE_DATA_DIR 覆盖。
 */

import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'

import { createDraftTaskHandler, createHeadlessDraftSession } from './handlers/draft-task.mjs'
import {
  ACTIVE_STATUSES,
  canTransition,
  dependencyGate,
  normalizeDependsOn
} from '../shared/fleet-core.mjs'
import {
  EVENTS,
  GITHUB_TOKEN_SECRET_KEY,
  GITHUB_TOKEN_SET_AT_STORAGE_KEY,
  REQUESTS
} from '../shared/fleet-protocol.mjs'
import {
  assertParamKeys,
  COMMAND_PARAM_KEYS,
  DIFF_PARAM_KEYS,
  METRIC_PARAM_KEYS,
  NO_PARAM_KEYS,
  TOKEN_PARAM_KEYS,
  WHY_PARAM_KEYS
} from '../shared/param-keys.mjs'
import {
  GITHUB_TOKEN_MAX_LENGTH,
  classifyGithubToken,
  redactSecret
} from './github/token-shape.mjs'
import { createGitDiff, createWorktreeDirtyProbe } from './host/git-diff.mjs'
import { createGitDiffStat } from './host/git-diffstat.mjs'
import { lastLaunchedEvent, lastLaunchedIndex } from './host/launch-anchor.mjs'
import {
  OrcaHostCallError,
  OrcaHostUnsupportedMethodError,
  createOrcaHost
} from './host/orca-host.mjs'
import {
  DEFAULT_HEADLESS_MODEL,
  DISPATCH_FAILURE_WINDOW_MS,
  HEADLESS_READ_MAX_LINES,
  SESSION_DISPLACED_AUDIT_KIND,
  createOrcaRunner,
  isHeadlessAgentKind,
  isHeadlessResultError,
  isSafeHeadlessModel,
  judgeHeadlessResultTail,
  judgeObservedSession
} from './host/orca-runner.mjs'
import { bindDirectGitPolicy } from './host/direct-git-policy.mjs'
import { PR_MAP_DELETE_REQUEST, PrMapValidationError, createPrMapStore } from './host/pr-map.mjs'
import { createWorktreeSalvager } from './host/worktree-salvage.mjs'
import { createTurnExhaustionAutoSalvage } from './host/auto-salvage.mjs'
import { createTaskActions } from './host/task-actions.mjs'
import { createFleetHookHandlers } from './hooks/fleet-hooks.mjs'
import {
  NON_DONE_AGENT_STATES,
  agentRoundIdFromEvents,
  createDoneLatch
} from './observer/done-latch.mjs'
import { createObserver, eventViewText } from './observer/observer.mjs'
import { createCleanupSurface } from './surface/cleanup.mjs'
import { createRecycleSurface } from './surface/recycle.mjs'
import { createSurfaceCommands } from './surface/commands.mjs'
import { createNotificationSync, NOTIFY_SEEN_KV_KEY } from './surface/notifications.mjs'
import { createStatusBarSync } from './surface/status-bar.mjs'

/** 设计基线：每项目并发上限 3 名主智能体（FLEET-CONSOLE-DESIGN.md §1.4）。 */
const DEFAULT_PROJECT_LIMIT = 3
/** 全局并发上限默认 8（与 DEFAULT_SCHEDULER_CONFIG.globalLimit 一致）。 */
const DEFAULT_GLOBAL_LIMIT = 8
/** globalLimit 的 settings 键：orca.storage KV（JSON 数字；插件 settings schema 尚未声明）。 */
export const GLOBAL_LIMIT_STORAGE_KEY = 'globalLimit'
const DEFAULT_POLL_INTERVAL_MS = 10_000
/** fleet.why 决策链条数上限（新→旧，PRD F-602）。 */
const WHY_CHAIN_MAX = 100
/**
 * D13 板首屏计时允许上报的指标名（与 editor/board.tsx 的 BoardMetricName 逐字一致）。
 * D75 追加两条归因读数，用来拆开 first-data-frame-ms 超 §4.2 线的两个候选根因：
 * - `snapshot-rpc-ms`：挂载后第一次 fleet.snapshot 的往返（大 → 主因在桥/RPC）。
 * - `data-to-frame-ms`：含数据快照 render 提交 → 帧回调真的触发（大 → 主因在合成/帧调度）。
 */
const BOARD_METRIC_NAMES = new Set([
  'first-frame-ms',
  'first-data-frame-ms',
  'snapshot-rpc-ms',
  'data-to-frame-ms'
])
/**
 * D42 脏数据上限：10_000ms。D41 取 60_000 是取错了量级——它挡的是「小时级挂钟漂移」，
 * 真机坏的是「几十秒级挂起间隔」（EV 805/806 = 46760/46761ms，仍被放行）。推导（可复算）：
 * - §4.2 验收线 = 首屏 <1000ms；真机现存最坏有效样本 462ms（EV 808）；含数据的口径还要加
 *   snapshot 往返（真机 442–516ms，archive §2.11/§2.12）。
 * - 按「比验收线再宽一个数量级」取 1000 × 10 = 10_000：合法慢挂载（冷库、宿主争用）仍入账并
 *   如实记为 §4.2 未达标；脏样本 46_760 比它大 4.6 倍，被挡。
 * - 10s 也是本插件已声明的时效边界（PRD §4.2「更新 ≤10s」、`DEFAULT_POLL_INTERVAL_MS`）：越过
 *   它，这个数的语义已经从「首屏耗时」变成「frame 被挂起了多久」，两种事实不能共用一个指标。
 */
const BOARD_METRIC_MAX_MS = 10_000
/** D42 上报来源面：目前只有编辑器 frame（迷你面板不上报指标），写进 detail 让行自解释。 */
const BOARD_METRIC_SURFACE = 'editor'
/**
 * D42 越界样本的去向：不写 `board.metric`（保 §4.2 读数干净），改记这一 kind 的可复核观测
 * （PRD F-5xx「异常要让人看见」——frame 侧 `.catch(() => {})` 会把抛错吞干净，只抛不记等于静默丢弃）。
 */
const BOARD_METRIC_REJECTED_KIND = 'board.metric.rejected'

/**
 * 给 task-actions 用的 host 补上 terminal.focus 适配方法（F-503）。orca-host.mjs 窄接口目前
 * 只包了 terminal.create/sendText/read；terminal.focus 是 host API ≥1.7 / capability
 * workspace:write 的 worker-only host call（plugin-host-api-terminal-methods.ts:47-80，
 * { terminalId } → { focused }）。这里在 main 接线层补，不动 orca-host.mjs（它与
 * terminal.close 一样归 host 桥收口，避免与并行改动冲突）；orca-host.mjs 之后若补了原生
 * focus，本适配自动让位（优先用原生方法）。
 * @param {ReturnType<typeof createOrcaHost>} host
 * @param {unknown} orca activate 收到的宿主对象（host.call / host.has 的来源）
 * @returns {host 或带 terminal.focus 的浅拷贝}
 */
export function withTerminalFocus(host, orca) {
  if (!host || typeof host.terminal?.focus === 'function') {return host}
  const callFn = /** @type {{ host?: { call?: unknown } }|undefined} */ (orca)?.host?.call
  if (typeof callFn !== 'function') {return host}
  const focus = async (params) => {
    if (typeof host.has === 'function' && !host.has('terminal.focus')) {
      throw new OrcaHostUnsupportedMethodError('terminal.focus', {
        since: 7,
        capability: 'workspace:write'
      })
    }
    try {
      return await /** @type {(method: string, params?: unknown) => Promise<unknown>} */ (callFn)(
        'terminal.focus',
        params
      )
    } catch (cause) {
      throw new OrcaHostCallError('terminal.focus', cause)
    }
  }
  return { ...host, terminal: { ...host.terminal, focus } }
}

/**
 * 展示面（statusBar.update / notifications.show / editor.open / workspace.readContext）的
 * 带探测 host.call：与 withTerminalFocus 同一姿势——`orca.host.has` 缺席按支持、明确不支持
 * 抛 OrcaHostUnsupportedMethodError。orca-host.mjs 的窄接口没有泛型 call（归 host 桥收口），
 * 波次 3 的 surface 模块在接线层拿这个函数当 `call` 注入，测试直接注入假 call。
 * @param {unknown} orca
 * @returns {((method: string, params?: unknown) => Promise<unknown>)|null} null = 宿主连 host.call 都没有
 */
export function createSurfaceCaller(orca) {
  const hostObj = /** @type {any} */ (orca)?.host
  if (typeof hostObj?.call !== 'function') {return null}
  return async (method, params) => {
    if (typeof hostObj.has === 'function' && !hostObj.has(method)) {
      throw new OrcaHostUnsupportedMethodError(method, {})
    }
    return hostObj.call(method, params)
  }
}

/**
 * GitHub token 的**读侧**（PR 通道唯一取 token 的地方，D43 收口成具名工厂）。
 * 键名与写入口 `fleet.setGithubToken` 共用 `GITHUB_TOKEN_SECRET_KEY`：两端各写一份字面量是
 * 典型静默失效点（token 写进去了、PR 通道永远读不到，且没有任何报错）。
 * 读失败按「缺失」返回 null——PR 只是 approve 的伴生动作，加密存储不可用不该让放行失败。
 * @param {unknown} orca
 * @returns {() => Promise<string|null>}
 */
export function createGithubTokenProvider(orca) {
  return async () => {
    try {
      const value = await /** @type {any} */ (orca)?.secrets?.get?.(GITHUB_TOKEN_SECRET_KEY)
      return typeof value === 'string' && value !== '' ? value : null
    } catch {
      return null
    }
  }
}

/**
 * 探测本机宿主加密存储的 at-rest 保护读数（D43 可行性探针的核心）。
 *
 * 两条路都要探，因为它们不是同一个 API：宿主把 `secrets.protection` 定义成 **host call**
 * （`orca-host.d.ts:98`，since host API 1.1，capability `secrets:own`，返回
 * `{ status: 'os-keyring' | 'unavailable' }`），而 worker 的 `orca.secrets` 便捷对象
 * （`orca-services.d.ts` 的 `SecretsApi`）只有 get/set/delete。先试 SecretsApi 上有没有
 * （未来宿主抬上去就不用改），再走 host call。
 *
 * `unavailable` 的含义是宿主在**写入前**就拒（`src/main/plugins/storage/plugin-secrets-store.ts:93-104`），
 * 也就是说 M3「一次真实 PR 走通」卡在宿主/系统层，不是插件缺代码。
 *
 * 只回读数，绝不回任何凭据内容；任何失败归成 `protection: null` + 截断后的 error，不外抛。
 * @param {unknown} orca
 * @returns {Promise<{ protection: 'os-keyring'|'unavailable'|null, via: string, error: string|null }>}
 */
export async function readSecretsProtection(orca) {
  /** @type {(v: unknown) => 'os-keyring'|'unavailable'|null} */
  const normalize = (value) => {
    if (typeof value === 'string')
      {return value === 'os-keyring' || value === 'unavailable' ? value : null}
    if (typeof value === 'object' && value !== null) {
      const status = /** @type {any} */ (value).status
      return status === 'os-keyring' || status === 'unavailable' ? status : null
    }
    return null
  }
  /** @type {{ via: string, protection: 'os-keyring'|'unavailable'|null, error: string|null }} */
  const result = { via: 'none', protection: null, error: null }

  const direct = /** @type {any} */ (orca)?.secrets?.protection
  if (typeof direct === 'function') {
    try {
      const protection = normalize(await direct.call(/** @type {any} */ (orca).secrets))
      if (protection !== null) {return { via: 'secrets.protection()', protection, error: null }}
      result.via = 'secrets.protection()'
      result.error = 'secrets.protection() 返回了认不出的形状'
    } catch (cause) {
      result.via = 'secrets.protection()'
      result.error = (cause instanceof Error ? cause.message : String(cause)).slice(0, 200)
    }
  }

  const call = createSurfaceCaller(orca)
  if (call === null) {
    return { ...result, error: result.error ?? '宿主没有 orca.host.call' }
  }
  try {
    const raw = await call('secrets.protection')
    const protection = normalize(raw)
    if (protection === null) {
      return {
        ...result,
        via: result.via === 'none' ? 'host.call(secrets.protection)' : result.via,
        error: result.error ?? 'secrets.protection 返回了认不出的形状'
      }
    }
    return { via: 'host.call(secrets.protection)', protection, error: null }
  } catch (cause) {
    return {
      via: 'host.call(secrets.protection)',
      protection: null,
      error: result.error ?? (cause instanceof Error ? cause.message : String(cause)).slice(0, 200)
    }
  }
}

/**
 * F-206 答复续跑的 sessionId 捕获：agent.status.changed payload 带 sessionId 时（host API 1.8，
 * plugin-events.ts:88,114），把它并进任务时间线最近一条 'launched' 事件的 payload。写法与
 * scheduler.captureHeadlessSessionId 同形（D83）：**就地更新那一条 launched** 优先（补记是锚点的
 * 第一次填充、不是新一轮运行，于是一条运行只留一条 launched）；只有 store 没实现 setEventPayload /
 * 改不到行 / 事件 id 不是整数时才退回**追加**一条新 'launched'（payload = 旧 payload 展开 +
 * sessionId，runId/paneKey/branch/worktree 元数据照抄）。orca-runner.resume 与
 * planResumeDispatch 读的都是最后一条 'launched'，两条写法都让它拿到
 * { runId, paneKey, sessionId }（缺 sessionId 会抛错）。
 * - 事件 payload 已带同一 sessionId → 跳过（agent.status.changed 每次状态变化都来，不能刷屏）；
 *   锚点还没有会话 id（首轮派发那条）→ 补记把它写定，resume 用的就是它。
 *   **例外（D84/D85 锚点单向化）**：锚点一旦写定就是本回合的续跑锚点，之后任何不同的
 *   sessionId 都**不得覆盖**它——一次 qodercli 运行同时挂两个会话 id（外层进程级 + 内层
 *   agent 级），进程退出那一刻的 done 带的是外层那个，追加下去等于把空壳写成锚点
 *   （真机 T-135：702a39e1 被 9a697ada 顶掉 → 续跑 97ms 干净退出，审计 §48.31）。
 *   这类观测只落一条 `session.displaced` 审计（判据单点 judgeObservedSession 的 'displaced'）。
 * - 找不到 'launched' 记录（反查命中但派发未落库的脏数据）→ 无处可挂，放弃，不影响主流程。
 * @param {FleetStoreLike} store
 * @param {string} taskId
 * @param {unknown} payload agent.status.changed 的原始 payload
 */
export async function captureAgentSessionId(store, taskId, payload) {
  const event = typeof payload === 'object' && payload !== null ? /** @type {any} */ (payload) : {}
  const sessionId =
    typeof event.sessionId === 'string' && event.sessionId !== '' ? event.sessionId : null
  if (sessionId === null) {return}
  const events = (await store.listEvents(taskId)) ?? []
  const lastLaunched = lastLaunchedEvent(events)
  if (lastLaunched === null) {return}
  const prev = lastLaunched.payload ?? {} ?? {}
  if (prev.sessionId === sessionId) {return}
  const verdict = judgeObservedSession(prev, sessionId)
  // D84 三道闸之一（另两道在 runner.enforceSessionAnchor / scheduler.captureHeadlessSessionId）：
  // 只有「锚点还没会话 id」才允许补记。lost（续跑轮没接上）与 displaced（首轮被进程级 id 顶掉）
  // 都不追加；审计归 runner（pollEvents 先看到证据、摘除与记账同处单点），这里只守闸。
  if (verdict.action !== 'fill') {
    if (verdict.action === 'displaced') {
      await safeAudit(store, SESSION_DISPLACED_AUDIT_KIND, {
        taskId,
        anchorSessionId: verdict.anchorSessionId,
        observedSessionId: sessionId,
        paneKey:
          typeof event.paneKey === 'string' && event.paneKey !== ''
            ? event.paneKey
            : (prev.paneKey ?? null),
        terminalId: typeof event.terminalId === 'string' ? event.terminalId : null,
        via: 'agent.status.changed'
      })
    }
    return
  }
  const next = {
    ...prev,
    // 旧 payload 缺 paneKey（launch 没回 terminalId）时用事件里的兜底，保持反查可用（续跑认它）。
    ...(prev.paneKey === undefined && typeof event.paneKey === 'string' && event.paneKey !== ''
      ? { paneKey: event.paneKey }
      : {}),
    sessionId
  }
  // D83（与 scheduler.captureHeadlessSessionId 同形）：就地更新优先，store 不支持 / 改不到行 /
  // 事件 id 非整数才退回追加（内存替身与老库的形状，行为与修复前逐字相同）。
  if (
    typeof store.setEventPayload === 'function' &&
    Number.isInteger(lastLaunched.id) &&
    (await store.setEventPayload(taskId, lastLaunched.id, next))
  ) {
    return
  }
  // F-601：追加的 launched 沿用被合并事件的 run 归属
  await store.appendEvent(taskId, 'launched', next, { runId: lastLaunched.runId ?? null })
}

/**
 * audit 条目的人读文本（fleet.why 决策链的 source='audit' 行）。口径：reason → note → prUrl →
 * outcome → from→to → 紧凑 JSON（去掉 taskId，避免与 kind 重复）；都为空回退 kind。
 * @param {string} kind @param {object|undefined|null} detail
 */
function auditChainText(kind, detail) {
  const d = detail && typeof detail === 'object' ? detail : {}
  for (const key of ['reason', 'note', 'prUrl', 'outcome']) {
    if (typeof d[key] === 'string' && d[key] !== '') {return d[key]}
  }
  if (typeof d.from === 'string' && typeof d.to === 'string' && d.from !== '' && d.to !== '') {
    return `${d.from} → ${d.to}`
  }
  try {
    const rest = { ...d, taskId: undefined }
    const json = JSON.stringify(rest)
    if (json !== undefined && json !== '{}') {return json.slice(0, 200)}
  } catch {
    // 循环引用等序列化失败回退 kind。
  }
  return kind
}

/**
 * fleet.why 决策链（F-602：任务为何处于当前状态）。来源三路：
 * - 任务时间线（store.listEvents，旧→新）：transition 带 from/to/reason，launched/timeout 等
 *   带各自 payload；kind='intervention' 的是人工干预记录（recordIntervention 落的事件），
 *   source 标 'intervention'，kind 用 payload.kind（approve/inject/…）。
 * - store 审计（appendAudit 的全局流）：store 实现 listAudits 时并入（SQLite 版从 F-406 起有
 *   这个读通道，按 { taskId } 在 SQL 里过滤；内存/测试替身可缺省，缺省时链只含时间线）。
 *   过滤仍按 detail.taskId === taskId 兜一层（task.* 条目都带）。
 * 文本复用 observer.eventViewText（与 TaskEventView.text 同一套摘要/截断口径）。
 * 排序：at 新→旧（解析失败按 0）；同刻按追加序（后写在前，时间线内 id 大者新）。≤100 条。
 * runId（F-601）：非空时时间线只取归属该 run 的事件；audit 行没有 run 归属，不受影响。
 * @param {FleetStoreLike} store @param {string} taskId @param {string|null} [runId]
 * @returns {Promise<Array<{ at: string, kind: string, source: 'event'|'audit'|'intervention', text: string }>>}
 */
async function buildWhyChain(store, taskId, runId = null) {
  /** @type {Array<{ at: string, kind: string, source: 'event'|'audit'|'intervention', text: string, _ord: number }>} */
  const entries = []
  let events = []
  try {
    events = (await store.listEvents(taskId, runId ? { runId } : undefined)) ?? []
  } catch {
    events = []
  }
  for (const event of events) {
    const payload = event.payload ?? {} ?? {}
    const isIntervention = event.kind === 'intervention'
    const kind =
      isIntervention && typeof payload.kind === 'string' && payload.kind !== ''
        ? payload.kind
        : event.kind
    const text = eventViewText(event)
    entries.push({
      at: event.at,
      kind,
      source: isIntervention ? 'intervention' : 'event',
      text: text !== '' ? text : kind,
      _ord: entries.length
    })
  }
  if (typeof (/** @type {any} */ (store).listAudits) === 'function') {
    let audits = []
    try {
      audits = (await /** @type {any} */ (store).listAudits({ taskId })) ?? []
    } catch {
      audits = []
    }
    for (const audit of audits) {
      const detail = audit.detail ?? {} ?? {}
      if (detail.taskId !== taskId) {continue}
      entries.push({
        at: audit.at,
        kind: audit.kind,
        source: 'audit',
        text: auditChainText(audit.kind, detail),
        _ord: entries.length
      })
    }
  }
  const atOf = (entry) => {
    const t = Date.parse(entry.at)
    return Number.isNaN(t) ? 0 : t
  }
  entries.sort((a, b) => atOf(b) - atOf(a) || b._ord - a._ord)
  return entries
    .slice(0, WHY_CHAIN_MAX)
    .map(({ at, kind, source, text }) => ({ at, kind, source, text }))
}

/**
 * 校验并发上限：有限数字且 ≥ 0 → 原样返回；否则 null（回默认值）。
 * @param {unknown} value
 * @returns {number|null}
 */
function validLimit(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

/**
 * 解析全局并发上限 globalLimit（FleetSnapshot.globalCap + scheduler config.globalLimit 同源）：
 * overrides.globalLimit（测试/接线覆盖）→ orca.storage KV 'globalLimit'（settings 可配通道，
 * 值为 JSON 数字）→ 默认 8。storage 读失败/值非法都回默认，不阻断 activate。
 * @param {unknown} orca
 * @param {{ globalLimit?: number }} [overrides]
 * @returns {Promise<number>}
 */
async function resolveGlobalLimit(orca, overrides = {}) {
  const override = validLimit(overrides?.globalLimit)
  if (override !== null) {return override}
  try {
    const stored = await /** @type {any} */ (orca)?.storage?.get?.(GLOBAL_LIMIT_STORAGE_KEY)
    return validLimit(stored) ?? DEFAULT_GLOBAL_LIMIT
  } catch {
    return DEFAULT_GLOBAL_LIMIT
  }
}

/**
 * 解析插件自有 SQLite 库路径。测试与部署可用 FLEET_CONSOLE_DATA_DIR 覆盖目录。
 * @param {NodeJS.ProcessEnv|Record<string, string|undefined>} [env]
 * @returns {string}
 */
export function resolveDbPath(env = process.env) {
  const dataDir =
    env.FLEET_CONSOLE_DATA_DIR ??
    (env.ORCA_USER_DATA_PATH
      ? join(env.ORCA_USER_DATA_PATH, 'plugins-data', 'fleet-console')
      : join(tmpdir(), 'fleet-console'))
  return join(dataDir, 'fleet.db')
}

/**
 * 解析派发失败观察窗口（毫秒）。默认 DISPATCH_FAILURE_WINDOW_MS（60000）；可用
 * FLEET_CONSOLE_DISPATCH_FAILURE_WINDOW_MS 覆盖，overrides 优先于环境变量。
 * 0 或负数表示关闭整条检测（D29 运行期开关）：调度器与 runner 都短路，不读终端。
 * @param {Record<string, string|undefined>} [env]
 * @param {number|string|undefined} [override]
 * @returns {number}
 */
export function resolveDispatchFailureWindowMs(env = process.env, override) {
  const raw = override ?? env.FLEET_CONSOLE_DISPATCH_FAILURE_WINDOW_MS
  if (raw === undefined || raw === null || raw === '') {return DISPATCH_FAILURE_WINDOW_MS}
  const parsed = typeof raw === 'number' ? raw : Number(raw)
  return Number.isFinite(parsed) ? parsed : DISPATCH_FAILURE_WINDOW_MS
}

/**
 * 模型档位覆盖被拒时记的 audit kind（D33）。真机对账入口：
 * `audit('config.headless_model_rejected')` 的 detail.reason 是被拒口径、detail.model 是回落值。
 * D35：detail 不再写脏值原文（可能含 shell 元字符），改记长度与掩码摘要。
 */
export const HEADLESS_MODEL_REJECTED_AUDIT_KIND = 'config.headless_model_rejected'

/**
 * worker 生命周期审计 kind（D34）。宿主契约原话见
 * `resources/plugins/types/orca-worker.d.ts:118-122`：worker 的 main 必须把 activate 作为**默认导出**
 * （"Orca calls it once when the worker starts and never calls a named `activate`"），
 * 可选的具名 `deactivate` 在停掉 worker 前被 await、上限 2 秒
 * （"An optional `export function deactivate()` is awaited, for up to 2 seconds, before it stops"）。
 * 两条都写进既有 audit 表：库里由此有「这一轮 worker 的起止时刻」，不必再靠合并时间戳倒推重载。
 */
export const WORKER_STARTED_AUDIT_KIND = 'worker.started'
export const WORKER_STOPPED_AUDIT_KIND = 'worker.stopped'

/**
 * 解析无头派发的模型档位并交代脏值（D33 加形态约束，D35 加 reason 与 `-` 前缀拒绝）。
 * 默认 DEFAULT_HEADLESS_MODEL（Efficient 经济档）；可用 FLEET_CONSOLE_HEADLESS_MODEL 覆盖，
 * overrides 优先于环境变量；未设直接回落且不记审计，显式空值回落记 `reason:'empty'`。
 *
 * WHY 形态约束（HEADLESS_MODEL_SHAPE，见 orca-runner）：值来自进程环境，而它会被拼成
 * `-m <值>` 的裸 token 交给宿主 shell 执行的一行命令，且该命令带 bypass_permissions。
 * 含空格/分号/引号/反引号的环境变量值等于往命令行里塞一段可执行片段；以 `-` 开头的值
 * 更阴——它吃掉 `-m` 的参数位、把自身当新旗标（D35）。不合口径就回落默认，
 * 并把原值交回 `rejected` 由调用方记审计（本函数仍是纯函数，不碰 store）。
 * 模型名的**有效性**仍由 CLI 校验——候选清单随版本变，写死白名单会挡新档位。
 * @param {Record<string, string|undefined>} [env]
 * @param {string|undefined} [override]
 * @returns {{ model: string, rejected: string|null, reason: 'empty'|'shape'|null }}
 */
export function resolveHeadlessModelDecision(env = process.env, override) {
  const raw = override ?? env.FLEET_CONSOLE_HEADLESS_MODEL
  if (raw === undefined || raw === null) {
    return { model: DEFAULT_HEADLESS_MODEL, rejected: null, reason: null }
  }
  const value = typeof raw === 'string' ? raw : String(raw)
  if (value === '') {return { model: DEFAULT_HEADLESS_MODEL, rejected: '', reason: 'empty' }}
  return isSafeHeadlessModel(value)
    ? { model: value, rejected: null, reason: null }
    : { model: DEFAULT_HEADLESS_MODEL, rejected: value, reason: 'shape' }
}

/** 被拒原值摘要里保留的字符数（够看出旗标形状，又不至于把整段脏值抄进库）。 */
const REJECTED_MODEL_PREVIEW_MAX = 24

/**
 * 被拒模型值的安全摘要（D35）：审计库是持久面，脏值可能含 shell 元字符与任意文本，
 * 整段抄进去等于把注入面换个地方再存一遍。这里只留长度 + 截断掩码：形态外的字符一律换成 `?`，
 * 够人眼判断「这是个旗标还是带了分隔符」，不够回放。
 * @param {unknown} value
 * @returns {{ length: number, preview: string, maskedCount: number, truncated: boolean }}
 */
export function summarizeHeadlessModelRejection(value) {
  const text = typeof value === 'string' ? value : value == null ? '' : String(value)
  const head = text.slice(0, REJECTED_MODEL_PREVIEW_MAX)
  let maskedCount = 0
  const preview = [...head]
    .map((char) => {
      if (/^[A-Za-z0-9._:/-]$/.test(char)) {return char}
      maskedCount += 1
      return '?'
    })
    .join('')
  return {
    length: text.length,
    preview,
    maskedCount,
    truncated: text.length > REJECTED_MODEL_PREVIEW_MAX
  }
}

/** @param {unknown} error */
const messageOf = (error) => (error instanceof Error ? error.message : String(error))

/** audit 失败不影响主流程。 @param {FleetStoreLike} store @param {string} kind @param {object} detail */
async function safeAudit(store, kind, detail) {
  try {
    await store.appendAudit?.(kind, detail)
  } catch {
    // 无审计通道时放弃记录（内存兜底 store 除外——它不会抛）。
  }
}

/**
 * 打开 store：优先 worker/store 的 SQLite 实现，缺失或打开失败时退化为内存实现。
 * @param {string} dbPath
 * @param {URL|undefined} storeModuleUrl 测试可注入假模块地址。
 * @returns {Promise<{ store: FleetStoreLike, kind: 'sqlite'|'memory', fallbackReason: string|null }>}
 */
async function openStore(dbPath, storeModuleUrl) {
  try {
    const url = storeModuleUrl ?? new URL('./store/fleet-store.mjs', import.meta.url)
    const mod = await import(url.href)
    if (typeof mod.createFleetStore !== 'function') {
      throw new TypeError('worker/store 缺少 createFleetStore 导出')
    }
    // node:sqlite 的 DatabaseSync 不会创建缺失的父目录：wiring 负责保证目录存在。
    if (storeModuleUrl === undefined && dbPath !== ':memory:') {
      mkdirSync(dirname(dbPath), { recursive: true })
    }
    // createFleetStore 可能是 async 工厂（worker/store 的 node:sqlite 实现就是），统一 await。
    const store = await mod.createFleetStore(dbPath)
    await store.open()
    return { store, kind: 'sqlite', fallbackReason: null }
  } catch (error) {
    const store = createInMemoryFleetStore()
    await store.open()
    return { store, kind: 'memory', fallbackReason: messageOf(error) }
  }
}

/** D10：启动加载最多 3 次、间隔 300ms（git merge 替换文件的瞬时窗口远小于 600ms）。 */
const SCHEDULER_LOAD_MAX_ATTEMPTS = 3
const SCHEDULER_LOAD_RETRY_DELAY_MS = 300

/** D20：连续失败多少帧后向操作者告警（每进程一次）；失败审计按 reason 去重并设硬上限。 */
const SCHEDULER_RECOVERY_ALERT_AFTER_FAILURES = 3
const SCHEDULER_RECOVERY_FAILED_AUDIT_CAP = 12

/**
 * 「模块文件暂时读不到」值得重试；「导出形状不对」是确定性失败，重试没有意义。
 * Node 的 ESM 解析失败码是 ERR_MODULE_NOT_FOUND，原文形如
 * "Cannot find module '…' imported from …"（审计 au 681 / D10 的证据即此形状）。
 * @param {unknown} error
 * @returns {boolean}
 */
function isTransientSchedulerLoadError(error) {
  const code = typeof error === 'object' && error !== null ? /** @type {any} */ (error).code : null
  if (code === 'ERR_MODULE_NOT_FOUND' || code === 'MODULE_NOT_FOUND' || code === 'ENOENT') {
    return true
  }
  return /Cannot find (?:module|package)|ERR_MODULE_NOT_FOUND|ENOENT/i.test(messageOf(error))
}

/**
 * 单次加载 scheduler（可选模块）：缺失或无预期导出时返回 null（tick 跳过、原因记 audit）。
 * deps 形状对齐 worker/scheduler 的 createFleetScheduler({ store, runner, clock, config })：
 * runner 是 RunnerPort（worker/host/orca-runner.mjs 的 host 桥实现）。
 * transient 区分「模块文件暂时读不到」（true，可重试）与「导出形状不对」（false，不重试）。
 * @param {{ store: FleetStoreLike, runner: unknown, host: unknown, observer: unknown,
 *   post: (payload: unknown) => void, projectLimit: number, globalLimit: number,
 *   dispatchFailureWindowMs: number, headlessModel: string, autoSalvage?: unknown|null }} deps
 * @param {() => Promise<unknown>} loadModule 默认动态 import；测试注入以摆脱导入缓存。
 * @returns {Promise<{ scheduler: unknown|null, reason: string|null, transient: boolean }>}
 */
async function attemptLoadScheduler(deps, loadModule) {
  let mod
  try {
    mod = await loadModule()
  } catch (error) {
    return {
      scheduler: null,
      reason: messageOf(error),
      transient: isTransientSchedulerLoadError(error)
    }
  }
  const factory =
    typeof (/** @type {any} */ (mod)?.createFleetScheduler) === 'function'
      ? /** @type {any} */ (mod).createFleetScheduler
      : typeof (/** @type {any} */ (mod)?.default) === 'function'
        ? /** @type {any} */ (mod).default
        : null
  if (!factory) {
    return {
      scheduler: null,
      reason: 'scheduler 模块缺少 createFleetScheduler/default 导出',
      transient: false
    }
  }
  try {
    const scheduler = factory({
      store: deps.store,
      runner: deps.runner,
      clock: () => Date.now(),
      // globalLimit 与 observer 的 globalCap 同源（resolveGlobalLimit），名额口径两处一致。
      config: {
        projectLimit: deps.projectLimit,
        globalLimit: deps.globalLimit,
        // D29：0/负数即关闭派发失败检测；默认 60000 与 DEFAULT_SCHEDULER_CONFIG 一致。
        dispatchFailureWindowMs: deps.dispatchFailureWindowMs,
        // 无头模型档位：默认 Efficient，调度器把它透传给 runner 的 buildHeadlessCommand。
        headlessModel: deps.headlessModel
      },
      // T-149：回合耗尽自动抢救（判据/闸门/幂等都在端口里，调度器只在 failed 收口后叫一次）。
      autoSalvage: deps.autoSalvage ?? null
    })
    if (!scheduler) {
      return { scheduler: null, reason: 'createFleetScheduler 未返回调度器', transient: false }
    }
    if (typeof scheduler.start === 'function') {
      await scheduler.start()
    }
    return { scheduler, reason: null, transient: false }
  } catch (error) {
    return { scheduler: null, reason: messageOf(error), transient: false }
  }
}

/** 默认重试延时（unref 不让定时器拖住进程退出）；测试注入 no-op 以避免真等 300ms。 */
function defaultSchedulerRetryDelay(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    timer.unref?.()
  })
}

/**
 * 把 orca 的 `agent.status.changed` payload（plugin-events.ts:60-90）转成 observer 的事件形状。
 * taskId 由 resolveAgentEventTaskId 从任务时间线的 'launched' 事件反查（调度器 dispatch 落库
 * { runId, paneKey }，orca 事件的 paneKey/terminalId/workspaceId 与之对上即命中任务）。
 * @param {unknown} payload
 */
function toFleetAgentEvent(payload) {
  const event = typeof payload === 'object' && payload !== null ? /** @type {any} */ (payload) : {}
  const state = typeof event.state === 'string' ? event.state : null
  return {
    taskId: null,
    kind: 'agent',
    state,
    text: typeof event.title === 'string' && event.title ? event.title : undefined,
    at: typeof event.receivedAt === 'number' ? new Date(event.receivedAt).toISOString() : undefined
  }
}

/**
 * D17：agent.status.changed 的结束原因（宿主类型 payload.mainAgent.outcome，
 * .orca/types/orca-host/index.d.ts）。顶层 outcome 仅作老宿主/替身的容错兜底。
 * 取不到返回 null，调用方按「维持原 done 收口」处理，绝不因缺字段丢事件。
 * @param {unknown} payload
 * @returns {string|null}
 */
function agentOutcomeOf(payload) {
  const raw = typeof payload === 'object' && payload !== null ? /** @type {any} */ (payload) : {}
  const mainAgent = raw.mainAgent
  const outcome =
    typeof mainAgent?.outcome === 'string' && mainAgent.outcome !== ''
      ? mainAgent.outcome
      : raw.outcome
  return typeof outcome === 'string' && outcome !== '' ? outcome : null
}

/** D19 收口前取证读取的尾部行数（沿用 pollEvents 口径：result 行总在尾部）。 */
const RESULT_PROBE_MAX_LINES = HEADLESS_READ_MAX_LINES
/**
 * D24：单次探针读改成有界重试。done 到达时 CLI 可能还没把 result 行写完，一次读取会撞上半行。
 * 尝试时刻（相对收口起点，毫秒）覆盖一个默认 tick 间隔（5000）——done 可能在 result 落盘后、
 * 下一 tick 前的任意时刻到达，重试窗口必须跨过一个 tick。
 */
const RESULT_PROBE_ATTEMPT_TIMES_MS = [0, 1500, 3000, 5000]
/** 单次 terminal.read 的超时：读取卡住也不能让一次尝试吞掉整个重试预算。 */
const RESULT_PROBE_READ_TIMEOUT_MS = 2_000
/** 探针去重缓存上限（task+终端+回合 key → 在飞/已完成的 probe promise），防长进程无界增长。 */
const RESULT_PROBE_CACHE_MAX = 512

/** @template T @param {Promise<T>} promise @param {number} ms @returns {Promise<T>} */
function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('result_probe_timeout')), ms)
    timer.unref?.()
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      }
    )
  })
}

/** @param {number} ms @returns {Promise<void>} */
function sleep(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    timer.unref?.()
  })
}

/**
 * 本回合（最后一次 launched 起）是否已有 headless_result 事件；有则返回它的 payload。
 * run 归属口径与旧实现一致：launched 行带 runId 时只认同 runId 的 result，否则认任意一条。
 * WHY 从尾往前找：capture(sessionId) 会在 result 之后追加 launched，不能用「最后一条 launched 之后」
 * 当回合边界；runId 相等才是同回合的可靠判据。
 * @param {Array<{ kind?: string, runId?: string|null, payload?: unknown }>} events
 * @param {string|null} roundRunId
 * @returns {Record<string, unknown>|null}
 */
function findRoundHeadlessResult(events, roundRunId) {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i]
    if (event?.kind !== 'headless_result') {continue}
    if (roundRunId !== null && event.runId !== roundRunId) {continue}
    return event.payload !== null && typeof event.payload === 'object'
      ? /** @type {Record<string, unknown>} */ (event.payload)
      : {}
  }
  return null
}

/** 已知 result 是否错误结束 → 探针结论。
 * `from` 点名这一行的来源（F-725 §2.1 只有 'tail' 才需要补记入账，'store' 说明账已经在库里）：
 * 两条分支的 payload 形状本来就不同——tail 是 runner 的归一化事件（kind/numTurns/…），
 * store 是落库的 headless_result 行（turns/tokens/…）。
 * @param {Record<string, unknown>} payload
 * @param {string|null} paneKey
 * @param {'store'|'tail'} from
 * @returns {{ status: 'ok'|'error', result: Record<string, unknown>, paneKey: string|null,
 *   from: 'store'|'tail' }}
 */
function probeOutcomeFromResult(payload, paneKey, from) {
  return isHeadlessResultError(payload)
    ? { status: 'error', result: payload, paneKey, from }
    : { status: 'ok', result: payload, paneKey, from }
}

/**
 * 探针与缺口审计共用的「本回合」口径：从时间线最近一条 'launched' 取 run 归属与终端键。
 * roundId 必须**跨 captureAgentSessionId 稳定**（它会在 result 之后追加一条同 payload 的
 * launched，事件 id 会变）：优先用 store runId，再退 payload.runId（capture 原样复制），最后才用
 * 事件 id 兜底；配合 paneKey 足以区分续跑（续跑换终端）。
 * @param {Array<{ kind?: string, id?: number, runId?: string|null, payload?: unknown }>} events
 * @returns {{ roundId: string, roundRunId: string|null, paneKey: string|null }|null}
 *   null = 时间线里没有 launched（回合无从定位）
 */
export function headlessRoundFromTimeline(events) {
  const launchedIndex = lastLaunchedIndex(events)
  if (launchedIndex < 0) {return null}
  const lastLaunched = events[launchedIndex]
  const payload = /** @type {Record<string, unknown>} */ (lastLaunched?.payload ?? {})
  const roundRunId = typeof lastLaunched?.runId === 'string' ? lastLaunched.runId : null
  const paneKey =
    [payload.paneKey, payload.terminalId].find(
      (value) => typeof value === 'string' && value !== ''
    ) ?? null
  return {
    roundRunId,
    paneKey,
    roundId:
      roundRunId ??
      (typeof payload.runId === 'string' && payload.runId !== ''
        ? payload.runId
        : `event:${lastLaunched?.id ?? launchedIndex}`)
  }
}

/**
 * D24 有界重试的探针主体：按 attemptTimesMs 逐次尝试，每次先看 store 本回合是否已有
 * headless_result（收口前的那次 ingest 很可能已经入账），没有才读终端尾部。
 * judgeHeadlessResultTail 区分 complete/partial/absent：complete 立即返回；partial（半行 result
 * 仍在写）与 absent 继续重试；预算用尽按 failed 返回，调用方仍按 done 收口并记 result_probe_failed。
 * @param {FleetStoreLike} store
 * @param {{ terminal: { read: Function } }} host
 * @param {{ taskId: string, paneKey: string, roundRunId: string|null, attemptTimesMs: number[] }} ctx
 * @returns {Promise<{ status: 'ok'|'error', result: Record<string, unknown>, paneKey: string|null,
 *   from: 'store'|'tail' } | { status: 'failed', reason: string, paneKey: string }>}
 */
async function runHeadlessResultProbe(
  store,
  host,
  { taskId, paneKey, roundRunId, attemptTimesMs }
) {
  let lastReason = 'no_result_line'
  for (let i = 0; i < attemptTimesMs.length; i += 1) {
    if (i > 0) {
      const wait = attemptTimesMs[i] - attemptTimesMs[i - 1]
      if (wait > 0) {await sleep(wait)}
    }
    // 先看时间线：收口前 ingest 或某一 tick 已经落了 headless_result 就不必再读终端。
    let events = null
    try {
      events = (await store.listEvents(taskId)) ?? []
    } catch {
      events = null
    }
    if (events !== null) {
      const stored = findRoundHeadlessResult(events, roundRunId)
      if (stored !== null) {return probeOutcomeFromResult(stored, paneKey, 'store')}
    }
    // 时间线还没有 → 读终端尾部，用 complete/partial/absent 判定是否继续重试。
    let read
    try {
      read = await withTimeout(
        host.terminal.read({ terminalId: paneKey, maxLines: RESULT_PROBE_MAX_LINES }),
        RESULT_PROBE_READ_TIMEOUT_MS
      )
    } catch (error) {
      lastReason = messageOf(error) || 'read_failed'
      continue
    }
    const verdict = judgeHeadlessResultTail(read?.lines)
    if (verdict.state === 'complete') {return probeOutcomeFromResult(verdict.result, paneKey, 'tail')}
    lastReason = verdict.state === 'partial' ? 'result_line_partial' : 'no_result_line'
  }
  return { status: 'failed', reason: lastReason, paneKey }
}

/**
 * F-725 §2.2 的缺口审计 kind：答「这一回合没账」，与 `agent_event.result_probe_failed`
 * （答「探针为什么没读到」）**并存**，不替换、不合并。
 */
const HEADLESS_RESULT_GAP_AUDIT_KIND = 'agent_event.headless_result_gap'
/** 回合收口态：只有迁到这两个才算「这一回合结束了」（F-725 §2.2 不变量的触发条件）。 */
const HEADLESS_SETTLE_STATES = new Set(['wait_review', 'failed'])

/**
 * F-725 §2.2：无头回合**收口那一刻**，若本回合时间线里没有 headless_result，落一条且仅一条缺口审计。
 *
 * 为什么挂在迁移落地之后而不是每个 tick 巡检：巡检会把历史任务也扫进来刷屏，而「这一回合没账」
 * 这件事只在收口那一刻成立。判据读**库**（本回合有无 result 行）而不是探针返回值：探针 ok 来自
 * store 的那一档、以及 §2.1 补记成功那一档，时间线里都已经有了，天然不记；补记抛错/端口缺失
 * 退回「只记审计」时又恰好被这里接住。
 *
 * 去重键 `taskId + roundId`（roundId 口径见 headlessRoundFromTimeline，与探针的回合键同一函数）。
 * `seen` 是**进程内** Set，不是持久幂等：worker 重启后同一回合若再收口一次会再记一条——刻意如此，
 * 重启后这条回合的账本本就需要新证据（真机 worker 因热重载频繁重启，见审计 §48）。
 * 只写审计：不碰 tasks/runs、不进 snapshot、不改迁移 detail。
 * @param {FleetStoreLike} store
 * @param {Set<string>} seen 本进程已点名的回合
 * @param {string} taskId
 * @param {{ probe: string, reason: string|null, deduped: boolean, statusBeforeSettle: string|null }} facts
 */
async function recordHeadlessResultGap(store, seen, taskId, facts) {
  // 同回合第二个 done 复用探针结论（deduped）时绝不刷第二条：这一回合由第一条 done 点名。
  if (facts.deduped) {return}
  const events = await readTaskTimeline(store, taskId)
  if (events === null) {return} // 读不到时间线 = 没证据说缺，宁可不记也不误记。
  const round = headlessRoundFromTimeline(events)
  if (round !== null && findRoundHeadlessResult(events, round.roundRunId) !== null) {return}
  let to = null
  for (let i = events.length - 1; i >= 0; i -= 1) {
    if (events[i]?.kind === 'transition') {
      to = /** @type {Record<string, unknown>|null} */ (events[i]?.payload ?? null)?.to ?? null
      break
    }
  }
  if (typeof to !== 'string' || !HEADLESS_SETTLE_STATES.has(to)) {return}
  const key = `${taskId}|${round?.roundId ?? ''}`
  if (seen.has(key)) {return}
  seen.add(key)
  await safeAudit(store, HEADLESS_RESULT_GAP_AUDIT_KIND, {
    taskId,
    roundId: round?.roundId ?? null,
    probe: facts.probe,
    reason: facts.reason,
    deduped: facts.deduped,
    paneKey: round?.paneKey ?? null,
    statusBeforeSettle: facts.statusBeforeSettle,
    to
  })
}

/**
 * D19/D24 收口前主动取证：`agent.status.changed done` 的真实 payload 没有 mainAgent/outcome，
 * 错误结束只能从终端 result 行判。这里在状态迁移**之前**取证：
 * - 本回合已有 headless_result → 按它的 isError/subtype/terminal_reason 判 error/ok（不读终端）；
 * - 否则按 RESULT_PROBE_ATTEMPT_TIMES_MS 有界重试：读终端尾部，complete → error/ok；
 *   partial（半行仍在写）/ absent → 继续；预算用尽 → failed（调用方仍按 done 收口 + 审计）。
 * 只在无头底座调用。
 *
 * D24 去重：同一 taskId + paneKey + 回合 runId 只允许一条探针在飞。第二个 done 事件复用同一条
 * promise（结果带 deduped:true），调用方据此跳过第二条 result_probe_failed 审计（真机 1014/1015
 * 就是同秒重复）。已完成的结果也留在缓存里，覆盖「第一条 probe 结束、迁移还没落地」那一段竞态。
 *
 * F-725 §2.1：`status:'ok'` 过去在调用方**什么都不做**——`from:'tail'` 那一档就是「终端里明明有
 * result 行、库里却没有」的静默丢失窗口（真机 T-165）。调用方据此把这一行经调度器的入账通道
 * 补记回去；`from:'store'` 说明账已经在库里，绝不能再补一遍。
 * @param {FleetStoreLike} store
 * @param {{ terminal?: { read?: Function }, has?: Function }|null|undefined} host
 * @param {string} taskId
 * @param {{ agentKind?: string|null, status?: string }|null|undefined} task
 * @param {{ cache?: Map<string, Promise<object>>, attemptTimesMs?: number[] }} [opts]
 * @returns {Promise<{ status: 'skipped'|'ok'|'error'|'failed', result?: object, reason?: string,
 *   paneKey?: string|null, deduped?: boolean, from?: 'store'|'tail' }>}
 */
async function probeHeadlessResultBeforeSettle(store, host, taskId, task, opts = {}) {
  if (!isHeadlessAgentKind(task?.agentKind)) {return { status: 'skipped' }}
  let events
  try {
    events = (await store.listEvents(taskId)) ?? []
  } catch {
    return { status: 'failed', reason: 'list_events_failed', paneKey: null }
  }
  const round = headlessRoundFromTimeline(events)
  if (round === null) {return { status: 'failed', reason: 'no_launched', paneKey: null }}
  const roundRunId = round.roundRunId
  const paneKey = round.paneKey
  // 回合去重键的稳定性判据见 headlessRoundFromTimeline（必须跨 captureAgentSessionId 不变）。
  const roundToken = round.roundId
  const stored = findRoundHeadlessResult(events, roundRunId)
  if (stored !== null) {return probeOutcomeFromResult(stored, paneKey, 'store')}
  if (paneKey === null) {return { status: 'failed', reason: 'no_pane_key', paneKey: null }}
  if (typeof host?.terminal?.read !== 'function') {
    return { status: 'failed', reason: 'terminal_read_unsupported', paneKey }
  }
  let supported = true
  try {
    supported = host.has ? host.has('terminal.read') : true
  } catch {
    supported = true
  }
  if (!supported) {return { status: 'failed', reason: 'terminal_read_unsupported', paneKey }}

  const cache = opts.cache ?? null
  const attemptTimesMs =
    Array.isArray(opts.attemptTimesMs) && opts.attemptTimesMs.length > 0
      ? opts.attemptTimesMs
      : RESULT_PROBE_ATTEMPT_TIMES_MS
  if (cache !== null) {
    const key = `${taskId}|${paneKey}|${roundToken}`
    const inflight = cache.get(key)
    if (inflight) {return { ...(await inflight), deduped: true }}
    const promise = runHeadlessResultProbe(store, host, {
      taskId,
      paneKey,
      roundRunId,
      attemptTimesMs
    })
    cache.set(key, promise)
    if (cache.size > RESULT_PROBE_CACHE_MAX) {
      const oldest = cache.keys().next().value
      if (oldest !== undefined) {cache.delete(oldest)}
    }
    return promise
  }
  return runHeadlessResultProbe(store, host, { taskId, paneKey, roundRunId, attemptTimesMs })
}

/**
 * result 行里可透传给审计/干预的取证字段（缺省的键整体省略，不写 null 占位）。
 * D19（done 取证）与 D37（error 收口取证）共用同一组字段，保证两条路径的口径一致。
 * @param {Record<string, unknown>} result
 * @returns {Record<string, unknown>}
 */
function resultLineForensics(result) {
  return {
    ...(typeof result.subtype === 'string' ? { subtype: result.subtype } : {}),
    ...(typeof result.terminal_reason === 'string'
      ? { terminal_reason: result.terminal_reason }
      : {}),
    ...(typeof result.error_code === 'string' ? { error_code: result.error_code } : {}),
    ...(Array.isArray(result.errors) ? { errors: result.errors } : {})
  }
}

/** D37 崩溃前现场里 lastOutputText 的截断长度（字符）。 */
const FAILURE_SCENE_TEXT_MAX = 240

/**
 * D37：宿主直接判错、且终端里压根没有 result 行时，插件手上只剩**已入账**的时间线事件。
 * 从尾往前取本任务最后一条 headless_output 与 tool_call 拼成崩溃前的现场；取不到的键省略。
 * WHY 不去读 ~/.qoder/projects/**.jsonl：那是宿主所有路径，越界且不可维护——本函数只保证
 * 「插件自己的库里能区分 CLI 流层崩溃与跑满轮次」。
 * @param {Array<{ kind?: string, payload?: unknown, at?: string }>|null|undefined} events
 * @returns {Record<string, string>}
 */
function collectFailureScene(events) {
  const rows = Array.isArray(events) ? events : []
  /** @type {{ payload?: unknown, at?: string }|null} */
  let lastOutput = null
  /** @type {{ payload?: unknown }|null} */
  let lastToolCall = null
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const row = rows[i]
    if (lastOutput === null && row?.kind === 'headless_output') {lastOutput = row}
    if (lastToolCall === null && row?.kind === 'tool_call') {lastToolCall = row}
    if (lastOutput !== null && lastToolCall !== null) {break}
  }
  const text = typeof lastOutput?.payload?.text === 'string' ? lastOutput.payload.text : ''
  const at = typeof lastOutput?.at === 'string' ? lastOutput.at : ''
  const tool = typeof lastToolCall?.payload?.tool === 'string' ? lastToolCall.payload.tool : ''
  return {
    ...(text !== ''
      ? {
          lastOutputText:
            text.length > FAILURE_SCENE_TEXT_MAX
              ? `${text.slice(0, FAILURE_SCENE_TEXT_MAX)}…`
              : text
        }
      : {}),
    ...(at !== '' ? { lastOutputAt: at } : {}),
    ...(tool !== '' ? { lastTool: tool } : {})
  }
}

/**
 * M1 的 task↔session 链接：用 agent 事件里的 paneKey/terminalId/workspaceId/workspaceListId 反查任务
 * （scheduler dispatch 在任务时间线写 'launched' { runId, paneKey }）。命中不了返回 null，
 * 事件按「找不到 taskId」忽略（scheduler.handleAgentEvent 对无 taskId 事件本就返回 false）。
 *
 * WHY 多键（D14 真机实测）：宿主 agent.status.changed 的 paneKey 是 `<uuid>:<uuid>` 形态，而我们落库的
 * launched.paneKey 是 `term_<uuid>`（与宿主 terminalId 同一口径）。旧实现 `paneKey ?? terminalId` 只取
 * 一个键，真实事件因此永远映射不到任务，TUI 收口整条断掉。这里两类键都拿去比：先比终端键
 * （paneKey / terminalId 对 launched 的 paneKey / terminalId），再退回 workspace 键
 * （workspaceId / workspaceListId 对 launched.runId）。
 *
 * WHY 只认最近一条 launched：续跑（F-206）与超时自动续跑都会追加新的 launched，旧回合的 pane 仍在
 * 宿主 agent 列表里且已 done；若仍按历史任意一条匹配，旧 pane 再推一次 done 就会把正在干活的任务
 * 误收口成 wait_review。故与 observer.collectRunningTaskPanes 同口径：终端键 / workspace 键各自只看
 * 最近一条 launched 的对应字段，只有当最近一条缺这类字段（给不出可比值）时才退回扫历史。
 * @param {FleetStoreLike} store
 * @param {unknown} payload
 * @returns {Promise<string|null>}
 */
async function resolveAgentEventTaskId(store, payload) {
  const event = typeof payload === 'object' && payload !== null ? /** @type {any} */ (payload) : {}
  const nonEmpty = (value) => (typeof value === 'string' && value !== '' ? value : null)
  const terminalKeys = [nonEmpty(event.paneKey), nonEmpty(event.terminalId)].filter(
    (value) => value !== null
  )
  const workspaceKeys = [nonEmpty(event.workspaceId), nonEmpty(event.workspaceListId)].filter(
    (value) => value !== null
  )
  if (terminalKeys.length === 0 && workspaceKeys.length === 0) {return null}
  let rows = []
  try {
    rows = (await store.listTasks()) ?? []
  } catch {
    return null
  }
  // launched newest-first：launched[0] 是当前回合，[1..] 是旧回合（续跑 / 超时续跑追加）。
  /** @type {Array<{ id: string, launched: any[] }>} */
  const candidates = []
  for (const row of rows) {
    let events = []
    try {
      events = (await store.listEvents(row.id)) ?? []
    } catch {
      continue
    }
    const launched = []
    for (let i = events.length - 1; i >= 0; i -= 1) {
      if (events[i].kind !== 'launched') {continue}
      launched.push(events[i].payload ?? {})
    }
    if (launched.length > 0) {candidates.push({ id: row.id, launched })}
  }
  // 每类键只比最近一条 launched 的对应字段；最近一条完全没有这类字段时才退回扫历史。
  const anchor = (launched, fields) =>
    fields.some((field) => nonEmpty(launched[0][field]) !== null) ? [launched[0]] : launched
  const findHit = (eventKeys, fields) => {
    if (eventKeys.length === 0) {return null}
    for (const candidate of candidates) {
      for (const launchedPayload of anchor(candidate.launched, fields)) {
        for (const field of fields) {
          const value = nonEmpty(launchedPayload[field])
          if (value !== null && eventKeys.includes(value)) {return candidate.id}
        }
      }
    }
    return null
  }
  return findHit(terminalKeys, ['paneKey', 'terminalId']) ?? findHit(workspaceKeys, ['runId'])
}

/**
 * D16/D85 收口 latch 的「当前回合」标识（口径单点在 observer/done-latch.mjs）：
 * 本回合**开启者**那条 'launched' 的事件 id。续跑（F-206）/ 超时自动续跑都会追加带
 * `resumed: true` 或换终端的 launched，标识随之变化 → 旧回合的 latch 失效；而同一个终端上
 * 只补 sessionId 的追加行**不**翻回合（D85：先前取「最后一条 launched」，done 处理器自己
 * 制造的补记行就把本轮的 working 置位作废了）。
 * @param {FleetStoreLike} store
 * @param {string} taskId
 * @param {Array<object>|null} [timeline] 已读好的时间线（done 路径与 hydration 共用一次读取）；
 *   省略时自己读。读失败 → null（回合未知，latch 按没置位处理）。
 * @returns {Promise<string|null>}
 */
async function currentAgentRoundId(store, taskId, timeline = undefined) {
  const events = timeline === undefined ? await readTaskTimeline(store, taskId) : timeline
  if (events === null) {return null}
  return agentRoundIdFromEvents(events)
}

/** 任务时间线（正序）；store 抖动 / 没有这条任务 → null，调用方按「读不到 = 没证据」处置。 */
async function readTaskTimeline(store, taskId) {
  try {
    return (await store.listEvents(taskId)) ?? null
  } catch {
    return null
  }
}

/**
 * D34：最近一轮 activate 的生命周期登记（store / 起始时刻 / 要释放的句柄）。
 * 宿主在停掉 worker 前 await 具名 `deactivate`（上限 2 秒），这是它唯一的入口。
 * @type {{ store: FleetStoreLike, storeKind: string, startedAt: number,
 *   disposers: Array<() => void> }|null}
 */
let workerLifecycle = null

/**
 * 宿主停 worker 前的收尾（D34）：释放本轮定时器/订阅，再记一条 worker.stopped 审计。
 * 三条硬约束：绝不抛错（宿主只看结果，抛错会变成宿主侧的硬杀记录）；必须在 2 秒内返回
 * （只有同步清理 + 一次既有 audit 写，不关 DB、不跑 git、不调宿主 API、不等网络）；
 * 审计写失败静默（safeAudit 本就吞错，收尾不该反过来影响停止流程）。
 * @returns {Promise<void>}
 */
export async function deactivate() {
  const lifecycle = workerLifecycle
  workerLifecycle = null
  if (lifecycle === null) {return}
  for (const dispose of lifecycle.disposers) {
    try {
      dispose()
    } catch {
      // 单个句柄清理失败不影响其余，也绝不漏给宿主。
    }
  }
  await safeAudit(lifecycle.store, WORKER_STOPPED_AUDIT_KIND, {
    pid: process.pid,
    at: new Date().toISOString(),
    storeKind: lifecycle.storeKind,
    uptimeSec: Math.max(0, Math.round((Date.now() - lifecycle.startedAt) / 1000))
  })
}

/**
 * @type {import('orca/worker').Activate}
 * @param {unknown} orca
 * @param {{ store?: FleetStoreLike, dbPath?: string, host?: unknown, observer?: unknown,
 *   storeModuleUrl?: URL, schedulerModuleUrl?: URL,
 *   schedulerLoader?: () => Promise<unknown>, schedulerRetryDelay?: (ms: number) => Promise<void>,
 *   schedulerRecoveryIntervalMs?: number, surfaceCall?: (method: string, params?: unknown) => Promise<unknown>,
 *   pollIntervalMs?: number,
 *   resultProbeAttemptTimesMs?: number[],
 *   projectLimit?: number, globalLimit?: number, dispatchFailureWindowMs?: number,
 *   headlessModel?: string,
 *   getDiffStat?: (input: { worktreePath: string, base: string|null }) => Promise<string|null>,
 *   gitDiff?: { getDiff: (task: unknown, options?: { page?: number }) => Promise<unknown> },
 *   hookConfig?: { branchTemplate?: string, denyPatterns?: readonly string[] }
 *   salvager?: { salvage: (input: object) => Promise<unknown> },
 *   autoSalvage?: { maybeSalvageOnTurnExhaustion: (task: object, evidence: unknown) => Promise<unknown> }} [overrides] 测试注入点（宿主只传 orca）。
 */
export default async function activate(orca, overrides = {}) {
  // §4.4 直连 git 闸门的接线：五个直连点（git-diff / git-diffstat / pr / change-summary / worktree-salvage）
  // 自持读取器，只在这里绑一次。
  // WHY 绑 orca 句柄而不是预检一次：worker 不能 `import 'orca'`（只有类型），设置值只能经 activate 参数取。
  bindDirectGitPolicy(overrides.directGitReader ?? orca)
  const host = overrides.host ?? createOrcaHost(orca)

  const dbPath = overrides.dbPath ?? resolveDbPath()
  const opened =
    overrides.store !== undefined
      ? { store: overrides.store, kind: 'injected', fallbackReason: null }
      : await openStore(dbPath, overrides.storeModuleUrl)
  const store = opened.store
  if (opened.kind === 'memory') {
    await safeAudit(store, 'store.fallback', {
      dbPath,
      reason: opened.fallbackReason,
      note: 'worker/store 缺失或打开失败：使用内存 store，重启丢数据（M0 降级路径）'
    })
  }
  // D34：本轮 activate 的释放句柄登记处——deactivate 只清这里记过的东西。
  // 只保留最近一轮：宿主每进程 activate 一次，测试反复 activate 也不该被上一轮的句柄牵连。
  const disposers = []
  workerLifecycle = { store, storeKind: opened.kind, startedAt: Date.now(), disposers }
  // D34：「worker 起来了」此前在持久面一行都没有，宿主回收/自动重载只能靠 revision 计数器倒退
  // 这种间接探针判断（T-82 的时间线误判即由此来）。这条把时点钉死。
  await safeAudit(store, WORKER_STARTED_AUDIT_KIND, {
    pid: process.pid,
    node: process.version,
    storeKind: opened.kind,
    dbPath
  })

  // RunnerPort：scheduler 的派发出口，由 host 桥实现（TUI 底座 A，见 worker/host/orca-runner.mjs）。
  let runner = overrides.runner ?? null
  if (!runner && overrides.runner !== null) {
    try {
      runner = createOrcaRunner(host, { store })
    } catch (error) {
      await safeAudit(store, 'runner.unavailable', { reason: messageOf(error) })
    }
  }

  // EVENTS.state 的原始推送通道（observer 注入 + 展示面钩子在其上叠一层，见 postState）。
  const panelsPost = (payload) => /** @type {any} */ (orca).panels.post(EVENTS.state, payload)
  // 波次 3 展示面钩子（F-505/F-507）：observer 先建，post 回调经由这个 ref 打到下方
  // reflect（在 taskActions 之后装配）。ref 未装配时 no-op，行为与旧版逐字节一致。
  const surfaceReflect = { current: /** @type {((payload: unknown) => void)|null} */ (null) }
  const postState = (payload) => {
    // D10/D20 运行期自愈：先起 scheduler 补加载再推送帧——post 抛错（宿主 panels.post 拒绝）
    // 也不能让自愈陪着挨饿；另外有独立重试定时器兜底（见 maybeRecoverScheduler 后的 startRecoveryTimer）。
    // 返回 promise 让 observer 的 `await post(...)` 等到结果，测试可确定性 await pollNow。
    const recovery = maybeRecoverScheduler()
    panelsPost(payload)
    try {
      surfaceReflect.current?.(payload)
    } catch {
      // 展示面异常永不漏回数据面（reflect 自身也全吞，这里只是双保险）。
    }
    return recovery
  }

  // D11：对账命中的 agent done 交回既有 agent.status.changed 转发路径收口。forwardAgentEvent 在
  // observer 之后才定义，用 holder 后填引用；observer 只负责发现命中项，状态机仍归 scheduler。
  const agentEventSink = /** @type {{ current: ((payload: unknown) => Promise<void>) | null }} */ ({
    current: null
  })

  // D16 收口 latch：会话启动瞬间的初始 done 不能当「干完了」，只认本回合先见过 working/blocked/waiting。
  const doneLatch = createDoneLatch()
  /**
   * D85 第二半：本进程重启后 done-latch 的「本轮见过非 done」位是空的（真机 audit：
   * worker.started 161 / stopped 160 —— dev 模式写插件目录就会冷启），重启后到达的合法 done
   * 会被判 no_working_seen 丢弃，任务只能白等一轮超时护栏 + 自动续跑。
   * 收口闸门之前按持久面重建**那一位**（时间线已在 done 路径读好，这里只补一次 getTask）；
   * 判据单点在 roundEvidenceFromPersisted，任何读失败都按「没证据」走 = D16 的保守方向不变。
   * @param {string} taskId @param {string|null} roundId @param {Array<object>|null} timeline
   * @returns {Promise<boolean>} 是否重建成功
   */
  const hydrateDoneLatchRound = async (taskId, roundId, timeline) => {
    if (roundId === null) {return false}
    try {
      const task = await store.getTask(taskId)
      return doneLatch.hydrateRound({ taskId, roundId, task, events: timeline }).seeded
    } catch {
      return false
    }
  }
  // D17：observer 轮询看到的 non-done 状态按与事件路径同口径喂 latch——事件丢失时只靠轮询也能
  // 放行收口；roundId 与事件侧同源（本回合开启者的 launched，D85），轮询刷新不会复活旧回合的 latch。
  const observePolledAgent = async (observation) => {
    try {
      const roundId = await currentAgentRoundId(store, observation.taskId)
      doneLatch.observe({ ...observation, roundId })
    } catch {
      // 喂 latch 失败不影响轮询（下一轮会再观察）。
    }
  }

  const observer =
    overrides.observer ??
    createObserver({
      store,
      host,
      post: postState,
      pollIntervalMs: overrides.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS,
      projectLimit: overrides.projectLimit ?? DEFAULT_PROJECT_LIMIT,
      // 全局并发上限：TaskView 之外的快照字段 globalCap（编辑器名额 = min(globalCap, Σ项目 limit)），
      // 与 scheduler config.globalLimit 同源。getDiffStat：wait_review/done 任务在 worktree 里
      // 跑 `git diff --shortstat <base>...HEAD`（内部任何失败都返回 null），测试可注入覆盖。
      globalCap: await resolveGlobalLimit(orca, overrides),
      getDiffStat: overrides.getDiffStat ?? createGitDiffStat(),
      onAgentEvent: (payload) => agentEventSink.current?.(payload),
      onAgentObservation: observePolledAgent
    })
  // D34：宿主停 worker 后这个轮询定时器若还活着，就会对着已经不存在的 panels 继续 post。
  disposers.push(() => observer.stop?.())

  const panels = orca.panels

  // fleet.snapshot 读路径的展示面重放钩子在下面接（见 surfaceReflect）；observer 先建，
  // 它的 post 回调与 panels.handle 都经由这个 ref。
  panels.handle(REQUESTS.snapshot, async (input) => {
    assertParamKeys({ face: REQUESTS.snapshot, params: input, allowed: NO_PARAM_KEYS })
    const snapshot = await observer.snapshot()
    surfaceReflect.current?.(snapshot)
    return snapshot
  })

  // D79：hook 配置在装配点取**一次**、交**同一个引用**给钩子与动作面（两边各自过 fleet-hooks 的
  // resolveFleetHookConfig，那是唯一解析口径）。WHY 不在这里先 resolveFleetHookConfig 一遍：解析结果
  // 的 denyPatterns 恒为数组，会让钩子把「显式加宽」当成已配置，翻转 D25 的「默认面只扫命令工具」口径。
  const hookConfig = overrides.hookConfig ?? null

  // M1 派发闭环的人工入口：createTask（校验 + 落库 + 推快照）与 action
  // （approve/reject/pause/resume/inject/answer/focus/markSeen，实现见 worker/host/task-actions.mjs）。
  // focus 需要 host.terminal.focus（orca-host.mjs 窄接口未包装）：接线层补适配方法（见
  // withTerminalFocus），生产 host.call 走 orca 宿主，测试 fake host.call 直接收 'terminal.focus'。
  // GitHub token 只从宿主 secrets 运行时读取（PRD 安全约束：永不落盘/DB/git config/日志）；
  // key 固定 GITHUB_TOKEN_SECRET_KEY（与写入口 fleet.setGithubToken 同源，见 shared/fleet-protocol.mjs），
  // 读取失败按缺失处理 → PR 通道记 pr.skipped，不影响 approve。
  // D46：salvage 的 git 侧实现（第 5 个直连点，add/commit 会写工作树）闸门在 createWorktreeSalvager
  // 内部走模块级绑定（上面已 bindDirectGitPolicy(orca)），这里只负责把实例注入动作面。
  // T-149：实例被提到局部变量——自动抢救端口复用同一个 salvager，git 写入口因此仍只有这一条。
  const salvager = overrides.salvager ?? createWorktreeSalvager()
  const taskActions = createTaskActions({
    store,
    observer,
    host: withTerminalFocus(host, orca),
    githubTokenProvider: createGithubTokenProvider(orca),
    salvager,
    hookConfig
  })
  panels.handle(REQUESTS.createTask, taskActions.createTask)
  panels.handle(REQUESTS.action, taskActions.action)

  // ── 波次 3 展示面（F-505/F-507/F-506）装配 ──────────────────────────────────
  // surfaceCall = 带 has 探测的 host.call（旧宿主缺 statusBar.update / editor.open 时抛
  // OrcaHostUnsupportedMethodError；各模块自己吞成 no-op/友好错误，不影响 worker 启动）。
  const surfaceCall = overrides.surfaceCall ?? createSurfaceCaller(orca)
  // D53：回收提示复用脏改动读数器（同一份 -uall 口径与计数护栏；闸门走 createWorktreeDirtyProbe
  // 内部的 allowLocalDirectGit 模块级绑定，上面已 bindDirectGitPolicy(orca)，不开新开关）。
  const cleanupSurface = createCleanupSurface({
    store,
    host: overrides.cleanupHost ?? host,
    dirtyProbe: overrides.cleanupDirtyProbe ?? createWorktreeDirtyProbe()
  })
  const statusBar = createStatusBarSync({ call: surfaceCall })
  const notifyOperator =
    surfaceCall === null
      ? null
      : (title, body) =>
          /** @type {(method: string, params?: unknown) => Promise<unknown>} */ (surfaceCall)(
            'notifications.show',
            { title, body }
          )
  const notifier = createNotificationSync({
    notify: notifyOperator,
    // F-507 真机取证：宿主只回 { delivered }，桌面通知被系统/宿主节流时用户其实没看到。
    // 每条落一次审计，线上才能机读地证明「发过、宿主认不认识这条」。
    onSent: (info) => store.appendAudit('notify.sent', info),
    // F-507 去重表落 KV：真机证伪了纯内存去重——activate 随宿主唤醒重复执行，同一告警
    // 每 poll 重放一次（审计里表现为每 20 秒一整轮 notify.sent）。内存 store 没有 kv 方法时
    // 传 null，退回内存语义。
    persist:
      typeof store.kvGet === 'function' && typeof store.kvSet === 'function'
        ? {
            load: () => store.kvGet(NOTIFY_SEEN_KV_KEY),
            save: (keys) => store.kvSet(NOTIFY_SEEN_KV_KEY, keys)
          }
        : null
  })
  const surfaceCommands = createSurfaceCommands({
    orca,
    call: surfaceCall,
    store,
    observer,
    taskActions,
    cleanup: cleanupSurface
  })

  /**
   * 一帧快照进展示面：状态栏节流同步（patch 相同不重发）+ 三类通知去重检查。
   * fire-and-forget 且自吞错误——挂在 observer post / fleet.snapshot 读路径上，展示面绝
   * 不允许把错误漏回数据面。F-505 保活评估（详见 worker/surface/status-bar.mjs 文件头）：
   * 状态栏由 worker 驱动，宿主承诺「声明 statusBarItems 的 trusted-worker 插件启用期间常驻」
   * （plugin-host-api-status-bar.ts:17-25）；worker 停 = 文本冻结在最后值，Orca 重启 = 回到
   * manifest 初始文本，随后 activate 重放（observer 首个 poll / fleet.snapshot 请求触发）。
   * @param {unknown} payload FleetSnapshot（非对象按空快照处理）
   */
  const reflect = (payload) => {
    const snapshot = typeof payload === 'object' && payload !== null ? payload : {}
    void Promise.all([statusBar.sync(snapshot), notifier.check(snapshot)]).catch(() => {})
  }
  surfaceReflect.current = reflect

  // F-506：面板/编辑器经 fleet.command 复用同一批 handler（editor.open / commands.run /
  // statusBar.update 都是 worker-only host call，frame 调不到；契约见 shared/fleet-protocol.mjs）。
  panels.handle(REQUESTS.command, async (input) => {
    const params = typeof input === 'object' && input !== null ? /** @type {any} */ (input) : {}
    assertParamKeys({ face: REQUESTS.command, params: input, allowed: COMMAND_PARAM_KEYS })
    return surfaceCommands.run(params.command, params.args)
  })
  // 命令面板路径：orca.commands.register（旧宿主/测试桩缺 API 时返回 0，请求面照常可用）。
  const commandsRegistered = surfaceCommands.register()

  // F-401/F-402 diff 产物与分页查看：{ taskId, page? } → git-diff 单页（≤64KiB patch，响应
  // 远低于桥的 256KiB/1MiB 上限；页数上限与页大小在 git-diff.mjs 收口）。校验/未命中任务抛错
  // （frame 侧 catch 行内提示），git 层失败由模块返回 { error }，不抛。
  // F-602 why 溯源：{ taskId, runId? } → 决策链（时间线 + 可读的 audit 层，新→旧 ≤100 条）。
  // runId（F-601 事件可按 run 查询）：时间线收窄到该 run 派发轮次的事件；空串按缺省。
  const gitDiff = overrides.gitDiff ?? createGitDiff()
  panels.handle(REQUESTS.diff, async (input) => {
    const params = typeof input === 'object' && input !== null ? input : {}
    assertParamKeys({ face: REQUESTS.diff, params: input, allowed: DIFF_PARAM_KEYS })
    const taskId = typeof params.taskId === 'string' ? params.taskId.trim() : ''
    if (taskId === '') {throw new Error('fleet.diff: taskId 必须是非空字符串')}
    const task = await store.getTask(taskId)
    if (!task) {throw new Error(`fleet.diff: 任务 ${taskId} 不存在`)}
    return gitDiff.getDiff(task, { page: params.page })
  })
  panels.handle(REQUESTS.why, async (input) => {
    const params = typeof input === 'object' && input !== null ? input : {}
    assertParamKeys({ face: REQUESTS.why, params: input, allowed: WHY_PARAM_KEYS })
    const taskId = typeof params.taskId === 'string' ? params.taskId.trim() : ''
    if (taskId === '') {throw new Error('fleet.why: taskId 必须是非空字符串')}
    const runId =
      typeof params.runId === 'string' && params.runId.trim() !== '' ? params.runId.trim() : null
    const task = await store.getTask(taskId)
    if (!task) {throw new Error(`fleet.why: 任务 ${taskId} 不存在`)}
    return { taskId, chain: await buildWhyChain(store, taskId, runId) }
  })

  // D13 板首屏计时上报：frame 的 console.info / window 全局不进插件日志，生产无可复核来源。
  // 这里把实测毫秒写进既有 audit 表（kind='board.metric'，detail={ name, ms, surface }），主会话可只读复核。
  // audit 表没有 task_id 列（worker/store/fleet-store.mjs:185），这条观测不属于任何任务，所以 detail 不带 taskId，
  // 走 listAudits() 全量通道读回；非法 name / 非 0…BOARD_METRIC_MAX_MS 整数的 ms 一律拒绝（不写脏数据）。
  panels.handle(REQUESTS.reportMetric, async (input) => {
    const params = typeof input === 'object' && input !== null ? /** @type {any} */ (input) : {}
    assertParamKeys({ face: REQUESTS.reportMetric, params: input, allowed: METRIC_PARAM_KEYS })
    const name = params.name
    const ms = params.ms
    if (!BOARD_METRIC_NAMES.has(name)) {
      throw new Error(`fleet.reportMetric: name 只能是 ${[...BOARD_METRIC_NAMES].join(' / ')}`)
    }
    if (!Number.isInteger(ms) || ms < 0) {
      throw new Error('fleet.reportMetric: ms 必须是非负整数')
    }
    // D42：越界值先落一条 board.metric.rejected 再抛错。抛而不记 = 静默丢弃（frame 吞掉错误），
    // 记而不抛 = 谎报成功；两者都要。非法形状（上面两条）仍只抛不记：那是坏调用，不是测量结果。
    if (ms > BOARD_METRIC_MAX_MS) {
      await store.appendAudit(BOARD_METRIC_REJECTED_KIND, {
        name,
        rejectedMs: ms,
        ceilingMs: BOARD_METRIC_MAX_MS,
        reason: 'exceeds-render-ceiling',
        surface: BOARD_METRIC_SURFACE
      })
      throw new Error(
        `fleet.reportMetric: ms=${ms} 超过渲染上限 ${BOARD_METRIC_MAX_MS}，按挂起/节流间隔处理，只记 ${BOARD_METRIC_REJECTED_KIND}`
      )
    }
    await store.appendAudit('board.metric', { name, ms, surface: BOARD_METRIC_SURFACE })
    return { ok: true }
  })

  // ── D43 凭据注入面（M3「一次真实 PR 走通」的插件侧最后一环）────────────────
  // 三条硬约束：① token 只能经 orca.secrets.set 进宿主加密存储——不落 SQLite（tasks/events/
  // audit/kv 任一表）、不落 orca.storage KV、不落日志、不进 argv、不进错误消息；② 返回体与
  // 审计只有**长度**；③ 写入口与读侧（createGithubTokenProvider）共用同一个键名常量。
  //
  // fleet.secretsProbe 是可行性探针：宿主 `unavailable` 时在写入前就拒
  // （plugin-secrets-store.ts:93-104），M3 的 PR 门这时卡在宿主/系统层而不是插件面——
  // 这条读数把「能不能注入」从推测变成实测。
  panels.handle(REQUESTS.secretsProbe, async (input) => {
    assertParamKeys({ face: REQUESTS.secretsProbe, params: input, allowed: NO_PARAM_KEYS })
    const probe = await readSecretsProtection(orca)
    const secretsApi = /** @type {any} */ (orca)?.secrets
    const api = /** @type {any} */ (orca)?.api
    return {
      ok: true,
      hostApi:
        api && typeof api.major === 'number' && typeof api.minor === 'number'
          ? { major: api.major, minor: api.minor }
          : null,
      secretsApi: {
        get: typeof secretsApi?.get === 'function',
        set: typeof secretsApi?.set === 'function',
        delete: typeof secretsApi?.delete === 'function',
        protection: typeof secretsApi?.protection === 'function'
      },
      hostHasProtection:
        typeof (/** @type {any} */ (orca)?.host?.has) === 'function'
          ? Boolean(/** @type {any} */ (orca).host.has('secrets.protection'))
          : null,
      protection: probe.protection,
      protectionVia: probe.via,
      protectionError: probe.error
    }
  })

  // fleet.setGithubToken：一次性写入。先校验形状再动宿主（别把垃圾写进加密存储），
  // 失败抛**脱敏**文案（frame / CLI 直接把 message 显示给审核人，漏一次明文即判负）。
  panels.handle(REQUESTS.setGithubToken, async (input) => {
    const params = typeof input === 'object' && input !== null ? /** @type {any} */ (input) : {}
    // F-751 §2.2：闸必须早于 classifyGithubToken 与任何宿主写——键名拼错是坏调用，不许留下痕迹或混进形状账。
    assertParamKeys({ face: REQUESTS.setGithubToken, params: input, allowed: TOKEN_PARAM_KEYS })
    const verdict = classifyGithubToken(params.token)
    if (!verdict.ok) {
      // 坏调用只记 reason + length（都不含内容），让「被挡过」这件事在库里可查而不是静默。
      await safeAudit(store, 'github.token.rejected', {
        reason: verdict.reason,
        length: verdict.length
      })
      throw new Error(
        `fleet.setGithubToken: token 形状不合格（${verdict.reason}）——需要 GitHub PAT` +
          `（ghp_/gho_/ghu_/ghs_/ghr_ 或 github_pat_ 前缀，或 40 位十六进制旧 token），` +
          `长度 1..${GITHUB_TOKEN_MAX_LENGTH}。输入内容不回显。`
      )
    }
    const probe = await readSecretsProtection(orca)
    try {
      await /** @type {any} */ (orca).secrets.set(GITHUB_TOKEN_SECRET_KEY, verdict.token)
    } catch (cause) {
      const detail = redactSecret(verdict.token, cause instanceof Error ? cause.message : cause)
      await safeAudit(store, 'github.token.write_failed', {
        key: GITHUB_TOKEN_SECRET_KEY,
        length: verdict.length,
        protection: probe.protection,
        error: String(detail).slice(0, 200)
      })
      throw new Error(
        `fleet.setGithubToken: 宿主 secrets.set 失败（protection=${probe.protection ?? 'unknown'}）: ` +
          `${String(detail).slice(0, 200)}`
      )
    }
    // 写后回读只比**长度**：这是「注入确实成功」的唯一可复核证据，且不外泄内容。
    let readBackLength = null
    try {
      const back = await /** @type {any} */ (orca).secrets.get(GITHUB_TOKEN_SECRET_KEY)
      readBackLength = typeof back === 'string' ? back.length : null
    } catch {
      readBackLength = null
    }
    const setAt = new Date().toISOString()
    try {
      await /** @type {any} */ (orca).storage?.set?.(GITHUB_TOKEN_SET_AT_STORAGE_KEY, setAt)
    } catch {
      // 时刻只是辅助读数，写不进不影响 token 已落库这一事实。
    }
    await safeAudit(store, 'github.token.set', {
      key: GITHUB_TOKEN_SECRET_KEY,
      length: verdict.length,
      protection: probe.protection,
      verified: readBackLength === verdict.length,
      readBackLength
    })
    return {
      ok: true,
      key: GITHUB_TOKEN_SECRET_KEY,
      protection: probe.protection,
      length: verdict.length,
      verified: readBackLength === verdict.length,
      readBackLength
    }
  })

  // fleet.githubTokenStatus：只读状态面，让审核人不接触明文即可确认注入成功。
  panels.handle(REQUESTS.githubTokenStatus, async (input) => {
    assertParamKeys({ face: REQUESTS.githubTokenStatus, params: input, allowed: NO_PARAM_KEYS })
    const probe = await readSecretsProtection(orca)
    /** @type {'present'|'absent'|'unreadable'} */
    let state = 'unreadable'
    /** @type {number|null} */
    let length = null
    try {
      const value = await /** @type {any} */ (orca).secrets.get(GITHUB_TOKEN_SECRET_KEY)
      if (typeof value === 'string') {
        state = value === '' ? 'absent' : 'present'
        length = value.length || null
      } else if (value === null || value === undefined) {
        state = 'absent'
      }
    } catch {
      // 宿主拒绝读（加密存储不可用 / 保险库读坏了）≠ 未配置——如实报 unreadable，别骗审核人。
      state = 'unreadable'
    }
    /** @type {string|null} */
    let setAt = null
    try {
      const stored = await /** @type {any} */ (orca).storage?.get?.(GITHUB_TOKEN_SET_AT_STORAGE_KEY)
      setAt = typeof stored === 'string' ? stored : null
    } catch {
      setAt = null
    }
    return {
      ok: true,
      key: GITHUB_TOKEN_SECRET_KEY,
      configured: state === 'present',
      state,
      length,
      protection: probe.protection,
      setAt,
      // 时刻来自插件自己记的 orca.storage，宿主没有「上次写入时间」读数——别当成宿主证据。
      setAtSource: setAt === null ? null : 'orca.storage'
    }
  })

  // ── D51 清除面：插件侧唯一能把 token 从宿主加密存储里拿掉的路径 ──────────────
  // 为什么必须存在：写错/写了测试值时此前只能等下一次 set 覆盖，于是「写假值→读回等长→清除」
  // 这段闭环没人敢在真机上做（留下一个看起来像真凭据的垃圾值，比没配更难查——approve 会拿它去撞 401）。
  // 宿主口径（`src/main/plugins/storage/plugin-secrets-store.ts:124-134` + `SecretsApi.delete` 返回
  // `Promise<void>`）：**对不存在的键是静默 no-op，既不抛错也不回报是否删掉了东西**。所以
  // 「原来有没有」只能自己先读一次判定，`cleared` 才有意义，幂等也才是可证的。
  panels.handle(REQUESTS.clearGithubToken, async (input) => {
    assertParamKeys({ face: REQUESTS.clearGithubToken, params: input, allowed: NO_PARAM_KEYS })
    const secrets = /** @type {any} */ (orca)?.secrets
    const probe = await readSecretsProtection(orca)
    if (typeof secrets?.delete !== 'function') {
      await safeAudit(store, 'github.token.clear_unsupported', { key: GITHUB_TOKEN_SECRET_KEY })
      throw new Error(
        'fleet.clearGithubToken: 宿主 SecretsApi 没有 delete（旧宿主），无法从插件侧清除 github_token'
      )
    }
    // 先读只为了两件事：① 判定「确实清掉了一个值」还是「本来就空着」；② 拿它做错误消息的脱敏依据。
    // 读到的值只在内存里，不落 KV、不落审计、不进返回体。
    let before = null
    /** @type {boolean|null} */
    let presentBefore = null
    try {
      const value = await secrets.get(GITHUB_TOKEN_SECRET_KEY)
      presentBefore = typeof value === 'string' ? value !== '' : false
      before = typeof value === 'string' ? value : null
    } catch {
      presentBefore = null // 读失败 ≠ 不存在：如实回报未知，别把「读不到」说成「已清空」。
    }
    try {
      await secrets.delete(GITHUB_TOKEN_SECRET_KEY)
    } catch (cause) {
      const detail = redactSecret(before, cause instanceof Error ? cause.message : cause)
      await safeAudit(store, 'github.token.clear_failed', {
        key: GITHUB_TOKEN_SECRET_KEY,
        protection: probe.protection,
        error: String(detail).slice(0, 200)
      })
      throw new Error(
        `fleet.clearGithubToken: 宿主 secrets.delete 失败（protection=${probe.protection ?? 'unknown'}）: ` +
          `${String(detail).slice(0, 200)}`
      )
    }
    /** 回读确认（宿主 delete 不回报结果，只有读能证明键真的没了）。读失败按未知处理。 */
    let confirmedAbsent = null
    try {
      const after = await secrets.get(GITHUB_TOKEN_SECRET_KEY)
      confirmedAbsent = after === null || after === undefined || after === ''
    } catch {
      confirmedAbsent = null
    }
    // setAt 与 token 必须同生共死：只清 token 会让状态面读成「未配置，但上次写入时间是三天前」。
    /** @type {boolean} */
    let hadSetAt = false
    try {
      const stored = await /** @type {any} */ (orca).storage?.get?.(GITHUB_TOKEN_SET_AT_STORAGE_KEY)
      hadSetAt = typeof stored === 'string' && stored !== ''
    } catch {
      hadSetAt = false
    }
    let setAtCleared = false
    try {
      const storage = /** @type {any} */ (orca).storage
      if (typeof storage?.delete === 'function')
        {await storage.delete(GITHUB_TOKEN_SET_AT_STORAGE_KEY)}
      else {await storage?.set?.(GITHUB_TOKEN_SET_AT_STORAGE_KEY, null)}
      setAtCleared = true
    } catch {
      setAtCleared = false
    }
    // 留痕但不留值：只有键名、布尔与 protection，任何地方都不出现 token 的长度之外的内容。
    await safeAudit(store, 'github.token.cleared', {
      key: GITHUB_TOKEN_SECRET_KEY,
      presentBefore,
      cleared: presentBefore === true && confirmedAbsent === true,
      confirmedAbsent,
      hadSetAt,
      setAtCleared,
      protection: probe.protection
    })
    return {
      ok: true,
      key: GITHUB_TOKEN_SECRET_KEY,
      cleared: presentBefore === true && confirmedAbsent === true,
      presentBefore,
      confirmedAbsent,
      hadSetAt,
      setAtCleared,
      protection: probe.protection
    }
  })

  // ── D45 fork+PR 映射面（配置面，映射值不是凭据，可入库可入日志）──────────────
  // 生效映射 = KV 单键 `pr_project_map` 的运行期覆盖 ∪ 源码默认（worker/host/pr-map.mjs）。
  // 三个面严格分工：这里只读写配置，**不**顺手开 PR——PR 仍是 approve 的伴生动作。
  // D59 补上注销面：没有它，源码默认项删不掉（越权通道只能改指），且写满 64 条即永久锁死映射面。
  const prMap = createPrMapStore({ store })

  panels.handle(REQUESTS.prMap, async (input) => {
    assertParamKeys({ face: REQUESTS.prMap, params: input, allowed: NO_PARAM_KEYS })
    // 视图带 `tombstoneCount`（D59）：被注销的键不会出现在 entries 里，只靠计数告诉操作人
    // 「这里刚关掉几条」，否则空视图会被误读成「映射本来就没有」。
    const view = await prMap.list()
    return { ok: true, ...view }
  })

  panels.handle(REQUESTS.setPrMap, async (input) => {
    let saved
    try {
      saved = await prMap.upsert(input)
    } catch (cause) {
      if (cause instanceof PrMapValidationError) {
        // 坏输入可能就是注入串：审计只有字段名 + 枚举 reason + 长度 + 枚举面名 face，绝不落输入原文。
        // 消息面例外地点名未知键（F-737），但 `note` 里那串键名是调用方自己写的，只进消息不落库。
        await safeAudit(store, 'pr.map.rejected', {
          field: cause.field,
          reason: cause.reason,
          length: cause.length,
          face: cause.face ?? null
        })
        throw new Error(cause.message)
      }
      throw new Error(
        `fleet.setPrMap: 映射写入失败: ${String(cause instanceof Error ? cause.message : cause).slice(0, 200)}`
      )
    }
    await safeAudit(store, 'pr.map.set', {
      ...saved.entry,
      entryCount: saved.entryCount,
      kvKey: prMap.kvKey
    })
    return { ok: true, ...saved }
  })

  // D59 注销面：`fleet.prMapDelete` input { projectId } → output { ok, projectId, tombstoned,
  // changed, entryCount, tombstoneCount }。`tombstoned` 说清这条是留了遮蔽标记（命中源码默认键），
  // `changed:false` 说清这次其实什么都没动（重复注销 / 该键本来就不存在）——都是幂等成功，不报错。
  panels.handle(PR_MAP_DELETE_REQUEST, async (input) => {
    let removed
    try {
      removed = await prMap.remove(input)
    } catch (cause) {
      if (cause instanceof PrMapValidationError) {
        // 与 setPrMap 同一纪律：审计只有字段名 + 枚举 reason + 长度 + 枚举面名 face，不落输入原文。
        // 这条审计靠 `face` 与写入口那条区分开（kind 相同，观测面已有按 kind 过滤的用法，不新增 kind）。
        await safeAudit(store, 'pr.map.rejected', {
          field: cause.field,
          reason: cause.reason,
          length: cause.length,
          face: cause.face ?? null
        })
        throw new Error(cause.message)
      }
      throw new Error(
        `fleet.prMapDelete: 映射注销失败: ${String(cause instanceof Error ? cause.message : cause).slice(0, 200)}`
      )
    }
    // 不回显被删的映射内容（upstream/fork/base 一概不进这条审计），只记键名与结构计数。
    await safeAudit(store, 'pr.map.delete', {
      projectId: removed.projectId,
      tombstoned: removed.tombstoned,
      changed: removed.changed,
      entryCount: removed.entryCount,
      tombstoneCount: removed.tombstoneCount,
      kvKey: prMap.kvKey
    })
    return { ok: true, ...removed }
  })

  // ── D50 工作树 / 分支回收面（本插件唯一的破坏性面）───────────────────────────
  // 回收此前只有提示（fleet.cleanup 命令 / recycle_hint 事件），没有通道。这里接执行档：
  // `apply` 缺省 false = 干跑，只算账不动手；真删要显式 apply:true，且逐条过三条判据
  // （merge-base 已并入 → 工作树真干净（含 LF→CRLF 假脏的甄别）→ fleet-agent/ 命名空间且非主线检出）。
  // 判据与 Windows「元数据已删但目录删不掉」的独立结局都在 worker/surface/recycle.mjs，接线只给数据源。
  // 脏读数复用 createWorktreeDirtyProbe（与 fleet.diff / 回收提示同一把 -uall 尺），闸门走模块级绑定。
  // 范围是第二条闸（T-143）：apply:true 还要 repo 或 allRepos:true 二者取一，否则 recycle.scope_undetermined；
  // input 原样透传，接线层不替调用方补范围。
  const recycleSurface =
    overrides.recycleSurface ??
    createRecycleSurface({
      store,
      dirtyProbe: overrides.recycleDirtyProbe ?? createWorktreeDirtyProbe()
    })
  panels.handle(REQUESTS.recycle, async (input) => recycleSurface.recycle(input))

  // EVENTS.state 推送 = observer.post（createObserver 注入）。外部事件源：agent.status.changed。
  // 命中任务的事件（paneKey/workspaceId 反查到 taskId）同时喂 observer（unseen/lastEvent）与
  // scheduler.handleAgentEvent（状态映射，AGENT_EVENT_MAP）；找不到 taskId 的事件只进 observer
  // 计数（scheduler 对无 taskId 事件返回 false 忽略）。scheduler 在下面才加载，用 ref 接住。
  // 返回 promise 供测试确定性 await；全链路自防御（orca 丢弃 handler 返回值，拒绝会变成
  // unhandledRejection，所以这里永不外抛）。
  const schedulerRef = /** @type {{ current: unknown }} */ ({ current: null })
  // D24：收口探针去重表（task+终端+回合 → 在飞/已完成 promise）。第二个同回合 done 复用它，
  // 不再发第二条探针，也不再重复记 result_probe_failed。
  const resultProbeCache = new Map()
  // F-725 §2.2：已点过头的无头回合（taskId|roundId）。**进程内**去重，不是持久幂等——worker 重启
  // 后同一回合若再收口一次会再记一条缺口审计（热重载频繁重启，见审计 §48），刻意如此。
  const headlessGapAudited = new Set()
  // 单测注入零延时尝试时刻，避免真等 1.5s/3s/5s；生产用常量。
  const resultProbeAttemptTimesMs =
    Array.isArray(overrides.resultProbeAttemptTimesMs) &&
    overrides.resultProbeAttemptTimesMs.length > 0
      ? overrides.resultProbeAttemptTimesMs
      : undefined
  // D14 诊断：done 事件映射不到任务 = 收口会漏。同一键组合每进程只记一次，避免刷审计。
  const unmappedAgentEventKeys = new Set()
  // D17：superseded 的 done 不是本轮完成（忽略 + 审计），同一键组合每进程只记一次。
  const supersededAgentEventKeys = new Set()
  const forwardAgentEvent = async (payload) => {
    try {
      const baseEvent = toFleetAgentEvent(payload)
      const taskId = await resolveAgentEventTaskId(store, payload)
      if (taskId === null) {
        observer.observeAgentEvent(baseEvent)
        if (baseEvent.state === 'done') {
          const event =
            typeof payload === 'object' && payload !== null ? /** @type {any} */ (payload) : {}
          const keyOf = (value) => (typeof value === 'string' ? value : '')
          const signature = [
            keyOf(event.paneKey),
            keyOf(event.terminalId),
            keyOf(event.workspaceId),
            keyOf(event.workspaceListId)
          ].join('|')
          if (!unmappedAgentEventKeys.has(signature)) {
            unmappedAgentEventKeys.add(signature)
            await safeAudit(store, 'agent_event.unmapped', {
              state: baseEvent.state,
              paneKey: keyOf(event.paneKey) || null,
              terminalId: keyOf(event.terminalId) || null,
              workspaceId: keyOf(event.workspaceId) || null,
              workspaceListId: keyOf(event.workspaceListId) || null
            })
          }
        }
        return
      }
      // F-206：payload.sessionId（host API 1.8）并进任务时间线最近 'launched'（追加一条新的
      // 'launched' 事件）——orca-runner.resume 读最后一条 'launched' 的 sessionId 做答复续跑。
      await captureAgentSessionId(store, taskId, payload)
      const event = { ...baseEvent, taskId }
      observer.observeAgentEvent(event)
      const raw =
        typeof payload === 'object' && payload !== null ? /** @type {any} */ (payload) : {}
      const outcome = agentOutcomeOf(raw)
      // D17：结束原因分流。success / 缺失 → 原 done 路径（宁可按 done 收口，绝不丢事件）；
      // failure/interruption → failed（agent_error）；cancellation → failed（agent_cancelled），
      // 但任务已终态（如 T-60 用户 cancel 已置 failed）时忽略；superseded → 不收口。
      let routedState = event.state
      let routedDetail
      let failedOutcome = null
      // D19/D37：失败收口的取证结论（signal + result 行字段 / 崩溃前现场），仅供审计与干预透传。
      // null = 这条失败路径压根没取证（不该发生，D37 之后 error 路径必带 signal）。
      let failureEvidence = null
      if (event.state === 'done') {
        if (outcome === 'superseded') {
          const signature = [
            taskId,
            typeof raw.paneKey === 'string' ? raw.paneKey : '',
            typeof raw.terminalId === 'string' ? raw.terminalId : '',
            typeof raw.sessionId === 'string' ? raw.sessionId : ''
          ].join('|')
          if (!supersededAgentEventKeys.has(signature)) {
            supersededAgentEventKeys.add(signature)
            await safeAudit(store, 'agent_event.done_ignored', {
              reason: 'superseded',
              taskId,
              paneKey: raw.paneKey ?? null,
              terminalId: raw.terminalId ?? null,
              sessionId: raw.sessionId ?? null
            })
          }
          return
        }
        if (outcome === 'cancellation') {
          const task = await store.getTask(taskId)
          // 用户 cancel（T-60）已把任务置为 failed：这次宿主确认不得二次迁移。
          if (task && !canTransition(task.status, 'failed')) {
            await safeAudit(store, 'agent_event.cancelled_ignored', {
              taskId,
              status: task.status,
              outcome,
              terminalId: raw.terminalId ?? null
            })
            return
          }
          routedState = 'cancelled'
          routedDetail = { outcome, reportedState: event.state }
        } else if (outcome === 'failure' || outcome === 'interruption') {
          routedState = 'error'
          routedDetail = { outcome, reportedState: event.state }
          failedOutcome = outcome
        }
      }
      // D16/D85：roundId 取**本回合开启者**的 launched，不是「最后一条 launched」——
      // 上面 captureAgentSessionId 可能刚追加一条同终端、只补 sessionId 的行，那不是新回合。
      // 只对未经 outcome 改写的 done / 非 done 观察生效：错误结束不该被「没见到 working」挡住。
      if (
        routedState === event.state &&
        (event.state === 'done' ||
          (event.state !== null && NON_DONE_AGENT_STATES.includes(event.state)))
      ) {
        const timeline = await readTaskTimeline(store, taskId)
        const roundId = await currentAgentRoundId(store, taskId, timeline)
        // D85 第二半：重启后的第一个 done 先按持久面补回「本轮见过非 done」那一位，再判收口。
        if (event.state === 'done') {await hydrateDoneLatchRound(taskId, roundId, timeline)}
        const verdict = doneLatch.observe({
          taskId,
          roundId,
          state: event.state,
          paneKey: raw.paneKey,
          terminalId: raw.terminalId,
          sessionId: raw.sessionId
        })
        if (verdict.audit !== null)
          {await safeAudit(store, 'agent_event.done_ignored', verdict.audit)}
        // 本回合还没见过非 done：保持 running，由 1800s 超时护栏 / 自动续跑兜底（不改成 failed）。
        if (verdict.decision === 'ignore_done') {return}
      }
      // D19：真机 payload 没有 mainAgent/outcome（audit §22.3），错误结束只能从终端 result 行判。
      // 在 done 状态迁移**之前**主动取证（D21 会在 failed 收口时关终端，迁完就读不到了）：
      // - 错误结果 → 转 error（AGENT_EVENT_MAP 映射 failed/agent_error），审计带 result_line 信号；
      // - 取证失败（终端关了/无权限/超时/没有 result 行）→ 只记审计，**仍按 done 收口**。
      // 宿主已经判错的分支（state=error / outcome=failure）走不到这里，由下面的 D37 补取证。
      // F-725 §2.2：本轮无头探针的形状结论，只在 done 路径且底座是无头时填（非无头不记缺口）。
      // 迁移落地处拿它点名「这一回合没账」；宿主直接判错的分支（state=error）由 D37 的
      // signal:'no_result_line' 进迁移 detail，不是静默丢失，本单不再叠加审计。
      /** @type {{ probe: string, reason: string|null, deduped: boolean, statusBeforeSettle: string|null }|null} */
      let headlessGap = null
      if (event.state === 'done' && routedState === 'done') {
        let task = null
        try {
          task = await store.getTask(taskId)
        } catch {
          task = null // 读任务失败也不改变收口路径（下一步 scheduler 仍会按 done 迁移）。
        }
        // D24：先做一次本任务专属的最后 ingest——done 会在下一 tick 前把任务迁出 running，tick 的
        // pollEvents 再也扫不到 result 行；这里直接读这条任务的终端尾部并**入账**（不迁移状态）。
        // 不限 running：任务已被别处迁走时也照样补读入账（真机停摆的复现点）。
        if (isHeadlessAgentKind(task?.agentKind)) {
          const ingestScheduler = schedulerRef.current
          if (
            ingestScheduler !== null &&
            typeof (/** @type {any} */ (ingestScheduler).ingestTaskEvents) === 'function'
          ) {
            try {
              await /** @type {any} */ (ingestScheduler).ingestTaskEvents(taskId)
            } catch {
              // 补读失败不影响收口：下面的重试探针仍会直接读终端。
            }
          }
        }
        if (task?.status === 'running') {
          /** @type {{ status: string, result?: unknown, reason?: string|null, paneKey?: string|null, deduped?: boolean, from?: string }} */
          let probe = { status: 'failed' }
          try {
            probe = await probeHeadlessResultBeforeSettle(store, host, taskId, task, {
              cache: resultProbeCache,
              attemptTimesMs: resultProbeAttemptTimesMs
            })
          } catch (error) {
            // F-725 §2.2：探针自身抛错过去会把整个 handler 带崩（外层 try 吞掉 = 任务停在 running
            // 且库里什么都看不到）。现在记 probe:'threw' 后照常按 done 收口。
            probe = { status: 'threw', reason: messageOf(error) || 'probe_threw' }
          }
          if (isHeadlessAgentKind(task?.agentKind)) {
            headlessGap = {
              probe: probe.status,
              reason: typeof probe.reason === 'string' ? probe.reason : null,
              deduped: probe.deduped === true,
              statusBeforeSettle: task.status ?? null
            }
          }
          if (probe.status === 'error') {
            const result = /** @type {Record<string, unknown>} */ (probe.result ?? {})
            const fields = resultLineForensics(result)
            routedState = 'error'
            routedDetail = { signal: 'result_line', reportedState: event.state, ...fields }
            failedOutcome = 'failure'
            failureEvidence = { signal: 'result_line', ...fields }
          } else if (probe.status === 'failed' && probe.deduped !== true) {
            // 去重命中的第二个 done 复用同一条在飞探针，绝不重复记 result_probe_failed（真机 1014/1015）。
            await safeAudit(store, 'agent_event.result_probe_failed', {
              taskId,
              reason: probe.reason ?? 'unknown',
              paneKey: probe.paneKey ?? null
            })
          } else if (probe.status === 'ok' && probe.from === 'tail') {
            // F-725 §2.1：探针从**终端尾部**读到完整 result 而库里这一回合没有它——补记走调度器的
            // 既有入账通道（先落事件带 dedupKey → creditRunUsage → 补会话锚点），main 不另写记账。
            // 只补数据不改路由：仍按 done 收口；error 分支的取证已经在迁移 detail 里，不重复入账。
            const settleScheduler = schedulerRef.current
            if (
              settleScheduler !== null &&
              typeof (/** @type {any} */ (settleScheduler).ingestHeadlessResult) === 'function'
            ) {
              try {
                await /** @type {any} */ (settleScheduler).ingestHeadlessResult(
                  taskId,
                  probe.result
                )
              } catch {
                // 入账抛错退回「只记审计不改收口」（下面的缺口审计会点名 probe:'ok'）。
              }
            }
          }
        } else if (isHeadlessAgentKind(task?.agentKind)) {
          // 探针整块被 `status === 'running'` 闸门跳过（任务已被别处迁走）：这一回合照样没走账。
          headlessGap = {
            probe: 'not_run',
            reason: null,
            deduped: false,
            statusBeforeSettle: task?.status ?? null
          }
        }
      }
      // D37：上面那块闸门只在 done 收口前跑，宿主直接把任务判成失败（state=error，或 done+
      // outcome=failure）时根本不执行——真机 T-96 因此只留下 `agent_error` 一句，CLI 流层崩溃与
      // 跑满轮次在库里长得一模一样。这里在迁移**之前**补一次尽力取证（D21 会在 failed 收口时关终端）：
      // - 读到 result 行（本回合已入账或终端尾部）→ 与 done 路径同一组字段，signal:'result_line'；
      // - 读不到 → 显式 signal:'no_result_line' + 已入账的崩溃前现场（lastOutputText/At、lastTool）。
      // 取证只写审计与干预，绝不改变状态机语义（error→failed 照旧）。
      if (routedState === 'error' && failureEvidence === null) {
        let errorTask = null
        try {
          errorTask = await store.getTask(taskId)
        } catch {
          errorTask = null
        }
        let probe = /** @type {{ status: string, result?: unknown }} */ ({ status: 'failed' })
        try {
          probe = await probeHeadlessResultBeforeSettle(store, host, taskId, errorTask, {
            cache: resultProbeCache,
            // 崩溃已经落定，终端不会再补写 result 行：只读一次，不占 done 路径的重试预算。
            attemptTimesMs: [0]
          })
        } catch {
          probe = { status: 'failed' } // 探针任何意外都不影响失败收口本身。
        }
        if (probe.status === 'ok' || probe.status === 'error') {
          failureEvidence = {
            signal: 'result_line',
            ...resultLineForensics(/** @type {Record<string, unknown>} */ (probe.result ?? {}))
          }
        } else {
          let events = []
          try {
            events = (await store.listEvents(taskId)) ?? []
          } catch {
            events = []
          }
          failureEvidence = { signal: 'no_result_line', ...collectFailureScene(events) }
        }
      }
      // T-149：D37 补的取证此前**只**进审计与干预，迁移自己的 detail 里一个字都没有——于是
      // 宿主直接把任务判成 error 的那条线（真机最常见的回合耗尽形状之一）上，任何读 transition
      // meta 的下游都看不到 subtype/terminal_reason。这里把它并进去，让「这条迁移为什么失败」
      // 在库里只有一处事实源（审计与本 detail 同字段，不是第二套判据）。
      if (failureEvidence !== null) {
        routedDetail = { ...routedDetail, ...failureEvidence }
      }
      const scheduler = schedulerRef.current
      if (scheduler && typeof (/** @type {any} */ (scheduler).handleAgentEvent) === 'function') {
        // 返回 false = 状态映射忽略（taskId 不存在/未知 state/非法迁移），无需处理。
        const changed = await /** @type {any} */ (scheduler).handleAgentEvent({
          ...event,
          state: routedState,
          payload,
          ...(routedDetail === undefined ? {} : { detail: routedDetail })
        })
        // F-725 §2.2：迁移**尝试落地后**才判缺口——判据读库里本回合有无 result 行，所以 §2.1 补记
        // 成功那一档自然不记；补记没跑成（端口缺失/抛错）、探针没读到、探针压根没跑，都留一条点名。
        // 不要求这次迁移真的生效：任务被别处先行收口（探针闸门跳过）时，「这一回合没账」同样成立，
        // 由「时间线最后一条 transition 是否落在 wait_review/failed」把关（见 recordHeadlessResultGap）。
        if (headlessGap !== null) {
          try {
            await recordHeadlessResultGap(store, headlessGapAudited, taskId, headlessGap)
          } catch {
            // 缺口审计写不出去也只能吞掉：收口已经落地，兜底面不许反过来卡住任务。
          }
        }
        // D17：错误/取消结束记审计（需人工接手），错误结束另发 needs_you 干预。
        if (changed && failedOutcome !== null) {
          await safeAudit(store, 'agent_event.failed_outcome', {
            taskId,
            outcome: failedOutcome,
            reason: 'agent_error',
            terminalId: raw.terminalId ?? null,
            sessionId: raw.sessionId ?? null,
            ...failureEvidence
          })
          try {
            await store.recordIntervention?.(taskId, 'needs_you', {
              reason: 'agent_error',
              outcome: failedOutcome,
              ...failureEvidence
            })
          } catch {
            // 干预通道失败不影响已生效的失败迁移。
          }
        } else if (changed && routedState === 'cancelled') {
          await safeAudit(store, 'agent_event.failed_outcome', {
            taskId,
            outcome: 'cancellation',
            reason: 'agent_cancelled',
            terminalId: raw.terminalId ?? null,
            sessionId: raw.sessionId ?? null
          })
        }
      }
    } catch {
      // 事件回流失败（store 读/观察/调度器映射抛错）不拖垮 worker。
    }
  }
  // D11：observer 的对账命中项从这里进同一条收口路径（幂等由 scheduler 状态机与 observer 去重保证）。
  agentEventSink.current = forwardAgentEvent
  let eventsSubscribed = false
  try {
    if (typeof orca.events?.on === 'function') {
      const subscription = orca.events.on('agent.status.changed', (payload) =>
        forwardAgentEvent(payload)
      )
      // D34：orca.events.on 返回 Disposable（orca-worker.d.ts:90-96，宿主侧只是本地 Set 移除，
      // 同步且不跨进程），停 worker 时一并退订。fake 宿主返回值不是对象时下面的可选调用即 no-op。
      disposers.push(() => subscription?.dispose?.())
      eventsSubscribed = true
    }
  } catch (error) {
    await safeAudit(store, 'events.subscribe_failed', { reason: messageOf(error) })
  }

  // 波次 2 护栏钩子注册（F-305 分支规范化 / F-304 工具拒绝 / F-302 回合计数）。
  // 事件名是 orca 真实 hook 闭集成员，与 manifest contributes.hooks 声明一一对应；
  // orca.hooks 缺席（旧宿主）静默跳过，注册失败记 audit——护栏缺席不能拖垮 worker。
  // 幂等：D10 运行期自愈补注册前先看 hooksRegistered，重复注册会破坏 F-304/F-305 既有行为。
  let hooksRegistered = false
  async function registerGuards() {
    if (hooksRegistered) {
      return
    }
    hooksRegistered = true
    try {
      if (typeof orca.hooks?.on === 'function') {
        const hooks = createFleetHookHandlers({
          store,
          scheduler: schedulerRef.current,
          config: hookConfig
        })
        for (const [event, handler] of Object.entries(hooks)) {orca.hooks.on(event, handler)}
      }
    } catch (error) {
      await safeAudit(store, 'hooks.register_failed', { reason: messageOf(error) })
    }
  }

  // scheduler 是并行开发的可选模块：缺失/构造失败时 observer/snapshot 照常，tick 跳过并记 audit。
  // D10：启动加载撞上 git merge 替换文件的瞬时窗口时重试（最多 3 次 / 300ms）；
  // transient=false（导出形状不对）重试无意义，立即收手。三次都失败才记 unavailable。
  let schedulerLoadSeq = 0
  const schedulerLoad =
    overrides.schedulerLoader ??
    (() => {
      // D20：每次尝试换查询串。真机复验证明 Node 24 不缓存失败的动态 import（失败后同 URL 能恢复），
      // 但宿主/loader 层的负缓存无法从 worker 侧排除——按尝试序号换 URL 是零成本的跨宿主防御。
      const base =
        overrides.schedulerModuleUrl ?? new URL('./scheduler/fleet-scheduler.mjs', import.meta.url)
      const url = new URL(base.href)
      url.searchParams.set('fleet_retry', String(schedulerLoadSeq + 1))
      schedulerLoadSeq += 1
      return import(url.href)
    })
  const schedulerRetryDelay = overrides.schedulerRetryDelay ?? defaultSchedulerRetryDelay
  // D33：模型覆盖值来自进程环境，形态不合口径就回落默认并留一条可对账的审计。
  // D35：detail 不再抄脏值原文（可能含 shell 元字符），改记 reason + 长度 + 掩码摘要。
  const headlessModelChoice = resolveHeadlessModelDecision(process.env, overrides.headlessModel)
  if (headlessModelChoice.rejected !== null) {
    const summary = summarizeHeadlessModelRejection(headlessModelChoice.rejected)
    await safeAudit(store, HEADLESS_MODEL_REJECTED_AUDIT_KIND, {
      model: headlessModelChoice.model,
      reason: headlessModelChoice.reason ?? 'shape',
      rejectedLength: summary.length,
      rejectedPreview: summary.preview,
      rejectedMaskedCount: summary.maskedCount,
      rejectedTruncated: summary.truncated,
      from:
        overrides.headlessModel !== undefined && overrides.headlessModel !== null
          ? 'overrides'
          : 'env'
    })
  }
  // ── F-712 一句话派发的理解面（T-163，契约见 shared/fleet-protocol.mjs 的 REQUESTS.draftTask）──
  // 摆在模型档位解析**之后**是有意的：草案会话的 `-m` 只能取这份启动配置读数，面板与用户话都无权
  // 改它（硬约束 5「草案不得带 model 键」的另一半）。项目清单经 observer 取（与 fleet.snapshot 同一条
  // 读路径，不新开数据通道），只喂 id + name 两个字段给模型当选项。
  const draftProjectsProvider =
    overrides.draftProjectsProvider ??
    (async () => {
      const snap = await observer.snapshot()
      return (Array.isArray(snap?.projects) ? snap.projects : []).map((project) => ({
        id: project?.id,
        name: project?.name ?? null
      }))
    })
  // 会话通道建不起来（宿主缺 terminal 面）时不拖垮 activate，与 runner.unavailable 同一处理：
  // 留一条审计，让理解面当场回 run_failed，面板照常降级成手填弹层。
  let draftSession = overrides.draftSession ?? null
  if (draftSession === null) {
    try {
      draftSession = createHeadlessDraftSession({
        host,
        model: headlessModelChoice.model,
        projectsProvider: draftProjectsProvider
      })
    } catch (error) {
      await safeAudit(store, 'draft.channel_unavailable', { reason: messageOf(error) })
    }
  }
  panels.handle(
    REQUESTS.draftTask,
    createDraftTaskHandler({
      runDraftSession: draftSession ?? (async () => ({ ok: false, reason: 'channel_unavailable' })),
      projectsProvider: draftProjectsProvider,
      onAudit: (kind, detail) => store.appendAudit(kind, detail)
    })
  )

  // T-149：回合耗尽自动抢救端口。动作本体沿用 D46 的同一个 salvager 实例（不自建 git 调用），
  // 所以 allowLocalDirectGit 仍是唯一开关；开关关掉时端口自己落一行 gate_closed 审计后收手。
  const autoSalvage = overrides.autoSalvage ?? createTurnExhaustionAutoSalvage({ store, salvager })
  const schedulerDeps = {
    store,
    runner,
    host,
    observer,
    projectLimit: overrides.projectLimit ?? DEFAULT_PROJECT_LIMIT,
    globalLimit: await resolveGlobalLimit(orca, overrides),
    dispatchFailureWindowMs: resolveDispatchFailureWindowMs(
      process.env,
      overrides.dispatchFailureWindowMs
    ),
    headlessModel: headlessModelChoice.model,
    autoSalvage,
    post: postState
  }
  const schedulerFirstLoadAt = Date.now()
  let schedulerAttempts = 0
  const attemptSchedulerLoad = async () => {
    schedulerAttempts += 1
    return attemptLoadScheduler(schedulerDeps, schedulerLoad)
  }

  let loadOutcome = { scheduler: null, reason: null, transient: false }
  for (let attempt = 0; attempt < SCHEDULER_LOAD_MAX_ATTEMPTS; attempt += 1) {
    loadOutcome = await attemptSchedulerLoad()
    if (loadOutcome.scheduler || !loadOutcome.transient) {
      break
    }
    if (attempt < SCHEDULER_LOAD_MAX_ATTEMPTS - 1)
      {await schedulerRetryDelay(SCHEDULER_LOAD_RETRY_DELAY_MS)}
  }
  schedulerRef.current = loadOutcome.scheduler
  if (!loadOutcome.scheduler) {
    await safeAudit(store, 'scheduler.unavailable', {
      reason: loadOutcome.reason,
      transient: loadOutcome.transient,
      attempts: schedulerAttempts
    })
  }

  // D10/D20 运行期自愈：启动后仍为 null 时，每个轮询帧补一次加载（postState 触发），另有独立
  // unref 定时器兜底——帧停发/宿主 post 抛错时也按轮询周期继续试。
  // 成功后接上 ref、补钩子（registerGuards 幂等），并记 scheduler.recovered：
  // attempts 是自启动起累计的加载次数，elapsedMs 是自首次加载尝试至今的毫秒数（都用于衡量这次自愈的代价）。
  // 失败必须可诊断（D20 真机取证：旧实现 catch 后静默，操作者分不清「没试」与「一直失败」）：
  // 每个 reason 首次出现记一条 scheduler.recovery_failed（按 reason 去重 + 硬上限，绝不逐帧刷），
  // 连续 ≥3 次失败再经既有通知通道发一条告警并记 scheduler.recovery_stalled（每进程一次）。
  // 进行中的恢复用同一个 promise 共享：并发帧（后台首帧 / 显式 pollNow）都等到审计落地，
  // 否则先摸到 ref 的那帧会让后续调用误以为已经完成。
  let schedulerRecovery = null
  let schedulerRecoveryFailures = 0
  let schedulerRecoveryAlerted = false
  let schedulerRecoveryTimer = null
  const recordedRecoveryReasons = new Set()

  const stopRecoveryTimer = () => {
    if (schedulerRecoveryTimer !== null) {
      clearInterval(schedulerRecoveryTimer)
      schedulerRecoveryTimer = null
    }
  }
  const startRecoveryTimer = () => {
    if (schedulerRef.current !== null || schedulerRecoveryTimer !== null) {
      return
    }
    schedulerRecoveryTimer = setInterval(
      () => {
        void maybeRecoverScheduler()
      },
      overrides.schedulerRecoveryIntervalMs ?? overrides.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS
    )
    schedulerRecoveryTimer.unref?.()
  }

  const notifySchedulerStalled = async (detail) => {
    const title = 'Fleet：调度器不可用，派发已停摆'
    const body = `scheduler 自愈连续失败 ${detail.failures} 次（${detail.reason}）。任务不会被派发，请重启插件（orca plugin restart）。`
    let delivered = null
    try {
      const result = await notifyOperator?.(title, body)
      delivered = /** @type {any} */ (result)?.delivered ?? null
    } catch {
      // 通知通道不可用（能力未批 / 宿主无窗口）：审计里记 delivered:null，不影响继续重试。
    }
    await safeAudit(store, 'scheduler.recovery_stalled', { ...detail, delivered })
  }

  const recordRecoveryFailure = async (outcome) => {
    schedulerRecoveryFailures += 1
    const detail = {
      reason: outcome.reason ?? 'unknown',
      attempts: schedulerAttempts,
      elapsedMs: Math.max(0, Date.now() - schedulerFirstLoadAt),
      failures: schedulerRecoveryFailures
    }
    if (
      !recordedRecoveryReasons.has(detail.reason) &&
      recordedRecoveryReasons.size < SCHEDULER_RECOVERY_FAILED_AUDIT_CAP
    ) {
      recordedRecoveryReasons.add(detail.reason)
      await safeAudit(store, 'scheduler.recovery_failed', detail)
    }
    if (
      !schedulerRecoveryAlerted &&
      schedulerRecoveryFailures >= SCHEDULER_RECOVERY_ALERT_AFTER_FAILURES
    ) {
      schedulerRecoveryAlerted = true
      await notifySchedulerStalled(detail)
    }
  }

  const maybeRecoverScheduler = () => {
    if (schedulerRef.current !== null && schedulerRecovery === null) {
      return undefined
    }
    if (schedulerRecovery === null) {
      schedulerRecovery = (async () => {
        if (schedulerRef.current !== null) {
          return
        }
        const outcome = await attemptSchedulerLoad()
        if (!outcome.scheduler) {
          await recordRecoveryFailure(outcome)
          return
        }
        schedulerRecoveryFailures = 0
        schedulerRef.current = outcome.scheduler
        stopRecoveryTimer()
        await registerGuards()
        await safeAudit(store, 'scheduler.recovered', {
          attempts: schedulerAttempts,
          elapsedMs: Math.max(0, Date.now() - schedulerFirstLoadAt)
        })
      })()
        .catch(() => {
          // 自愈失败按没发生处理，下个轮询周期再试；绝不拖垮 worker。
        })
        .finally(() => {
          schedulerRecovery = null
        })
    }
    return schedulerRecovery
  }

  if (schedulerRef.current === null) {
    startRecoveryTimer()
  }
  // D34：deactivate 要收的两条定时器句柄——自愈重试、调度器自身的 tick 轮询（tick 会打宿主，
  // 停 worker 后继续跑等于对着已消失的面板/终端发指令）。dispose/stop 都只在实例上做一次可选调用。
  disposers.push(stopRecoveryTimer)
  disposers.push(() => {
    const scheduler = /** @type {any} */ (schedulerRef.current)
    if (!scheduler) {return}
    if (typeof scheduler.dispose === 'function') {scheduler.dispose()}
    else if (typeof scheduler.stop === 'function') {scheduler.stop()}
  })

  await registerGuards()

  observer.start()

  // activate 重放（F-505 首帧兜底）：面板没打开的冷启动窗口，也要尽快把状态栏和通知去重表
  // 对上现状。刻意推迟到宏任务（setTimeout 0 + unref）而不是 await：observer.start() 自带
  // 一轮立即 pollNow，其 emit 经 postState→reflect 送来第一个帧；若在这里 await snapshot，
  // 会插进 pollNow 的 await 链抢跑 revision/微任务序——worker/observer 的接线测试以
  // 「activate 后首查 fleet.snapshot 仍为 revision 0」为契约，不能被微任务泵顶掉。
  // snapshot 失败静默——poll 会兜底。
  const warmUpFrame = setTimeout(() => {
    void observer
      .snapshot()
      .then(reflect)
      .catch(() => {})
  }, 0)
  warmUpFrame.unref?.()
  // D34：这个一次性兜底帧也算本轮句柄——worker 已被停掉时不该再往展示面推最后一帧。
  disposers.push(() => clearTimeout(warmUpFrame))

  return {
    host,
    runner,
    store,
    storeKind: opened.kind,
    observer,
    // D10：getter 让调用方看到运行期自愈后的最新实例（启动时可能为 null）。
    get scheduler() {
      return schedulerRef.current
    },
    taskActions,
    gitDiff,
    eventsSubscribed,
    surface: {
      statusBar,
      notifier,
      commands: surfaceCommands,
      cleanup: cleanupSurface,
      commandsRegistered
    }
  }
}

/**
 * 内存兜底 Store：FleetStoreContract（shared/fleet-store-contract.mjs）的最小实现，
 * 仅在 worker/store 缺失或打开失败时使用；重启丢数据，audit 会记录降级原因。
 * @returns {FleetStoreLike & Record<string, Function>}
 */
/** 对齐 sqlite fleet-store asCount：有限数字放行，null/缺席归 null（该字段不动），非法值抛错。 */
function usageNumber(value) {
  if (value == null) {return null}
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new TypeError('fleet-store: usage 字段必须是有限数字或 null')
  }
  return value
}

export function createInMemoryFleetStore() {
  /** @type {Map<string, object>} */
  const tasks = new Map()
  /** @type {Map<string, Map<string, object>>} taskId → (idempotencyKey 无关) events */
  const eventsByTask = new Map()
  /** @type {Map<string, { turns: number|null, tokens: number|null }>} */
  const usageByTask = new Map()
  /** @type {Array<{ id: number, kind: string, detail: object, at: string }>} */
  const audits = []
  /** @type {Map<string, string>} idempotencyKey → taskId */
  const idempotency = new Map()
  /** D83：sqlite 版 dedup_key 唯一索引的内存等价物（`taskId|kind|dedupKey` → 首条 event id）。 @type {Map<string, number>} */
  const dedupIndex = new Map()
  /** D83：本轮已入账的用量高水位（runId → { turns, tokens }），对齐 sqlite runs.charged_*。 @type {Map<string, { turns: number, tokens: number }>} */
  const chargedByRun = new Map()
  let eventSeq = 0
  let taskSeq = 0
  let auditSeq = 0

  const nowIso = () => new Date().toISOString()
  const touch = (row) => {
    row.updatedAt = nowIso()
  }

  const store = {
    async open() {},
    async close() {},

    /** @param {object} input */
    async createTask(input) {
      const params = typeof input === 'object' && input !== null ? input : {}
      if (params.idempotencyKey && idempotency.has(params.idempotencyKey)) {
        return tasks.get(/** @type {string} */ (idempotency.get(params.idempotencyKey)))
      }
      const now = nowIso()
      /** @type {object} */
      const row = {
        id: `T-${++taskSeq}`,
        title: String(params.title ?? ''),
        prompt: String(params.prompt ?? ''),
        projectId: params.projectId ?? 'default',
        status: 'pending_approval',
        agentKind: params.agentKind ?? 'claude-code',
        base: params.base ?? null,
        branch: null,
        worktreeName: null,
        worktreePath: null,
        prUrl: null,
        diffStat: null,
        idempotencyKey: params.idempotencyKey ?? null,
        timeoutSec: params.timeoutSec ?? 1800,
        maxTurns: params.maxTurns ?? null,
        budgetUsd: params.budgetUsd ?? null,
        // 拆单（F-106）：对齐 sqlite v3 行形状（dependsOn 数组、parentTaskId 血缘标签）。
        dependsOn: params.dependsOn === undefined ? null : normalizeDependsOn(params.dependsOn),
        parentTaskId:
          typeof params.parentTaskId === 'string' && params.parentTaskId !== ''
            ? params.parentTaskId
            : null,
        resumedCount: 0,
        startedAt: null,
        finishedAt: null,
        createdAt: now,
        updatedAt: now
      }
      tasks.set(row.id, row)
      if (row.idempotencyKey) {idempotency.set(row.idempotencyKey, row.id)}
      return row
    },

    /** @param {string} taskId */
    async getTask(taskId) {
      return tasks.get(taskId) ?? null
    },

    /**
     * @param {{ projectId?: string, status?: string|string[] }} [filter]
     */
    async listTasks(filter = {}) {
      let rows = [...tasks.values()]
      if (filter.projectId !== undefined) {
        rows = rows.filter((row) => row.projectId === filter.projectId)
      }
      if (filter.status !== undefined) {
        const wanted = Array.isArray(filter.status) ? filter.status : [filter.status]
        rows = rows.filter((row) => wanted.includes(row.status))
      }
      return rows.sort((a, b) =>
        a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0
      )
    },

    /** @param {string} taskId @param {string} to @param {object} [meta] */
    async transitionTask(taskId, to, meta = {}) {
      const row = tasks.get(taskId)
      if (!row) {throw new Error(`transitionTask: 未知任务 ${taskId}`)}
      if (!canTransition(row.status, to)) {
        throw new Error(`transitionTask: 非法迁移 ${row.status} → ${to}`)
      }
      const from = row.status
      row.status = to
      if (to === 'running' && !row.startedAt) {row.startedAt = nowIso()}
      if (to === 'done' || to === 'failed') {row.finishedAt = nowIso()}
      touch(row)
      await store.appendEvent(taskId, 'transition', {
        from,
        to,
        reason: meta.reason ?? null,
        actor: meta.actor ?? null,
        detail: meta.detail ?? null
      })
      return row
    },

    /**
     * 对齐 sqlite store 的扩展（调度器 launch 后落 worktree 元数据与 base）：undefined 字段保持不变、
     * null/字符串写入；未知任务抛错。字段清单必须跟 `fleet-store.mjs` 的 setTaskWorktree 一致，
     * 否则 sqlite 打不开的降级路径会静默丢掉 base（fleet.diff 与 change_summary 都靠它）。
     * @param {string} taskId @param {{ base?: string|null, branch?: string|null, worktreeName?: string|null, worktreePath?: string|null }} patch
     */
    async setTaskWorktree(taskId, patch = {}) {
      const row = tasks.get(taskId)
      if (!row) {throw new Error(`setTaskWorktree: 未知任务 ${taskId}`)}
      for (const value of [patch?.base, patch?.branch, patch?.worktreeName, patch?.worktreePath]) {
        if (value !== undefined && value !== null && typeof value !== 'string') {
          throw new TypeError('setTaskWorktree: patch 字段必须是字符串或 null')
        }
      }
      if (patch?.base !== undefined) {row.base = patch.base}
      if (patch?.branch !== undefined) {row.branch = patch.branch}
      if (patch?.worktreeName !== undefined) {row.worktreeName = patch.worktreeName}
      if (patch?.worktreePath !== undefined) {row.worktreePath = patch.worktreePath}
      touch(row)
      return row
    },

    /**
     * 对齐 sqlite store 的扩展（契约名固定，PR 通道 task-actions 调用）：undefined 字段保持
     * 不变、null/字符串写入；未知任务抛错。
     * @param {string} taskId @param {{ prUrl?: string|null, diffStat?: string|null }} patch
     */
    async setTaskReview(taskId, patch = {}) {
      const row = tasks.get(taskId)
      if (!row) {throw new Error(`setTaskReview: 未知任务 ${taskId}`)}
      for (const value of [patch?.prUrl, patch?.diffStat]) {
        if (value !== undefined && value !== null && typeof value !== 'string') {
          throw new TypeError('setTaskReview: patch 字段必须是字符串或 null')
        }
      }
      if (patch?.prUrl !== undefined) {row.prUrl = patch.prUrl}
      if (patch?.diffStat !== undefined) {row.diffStat = patch.diffStat}
      touch(row)
      return row
    },

    /** @param {{ projectLimit: number, globalLimit: number }} limits */
    async claimNextQueued(limits) {
      // 「在跑」= running/wait_review 占槽；queued 候选不占自己的槽（否则上限=1 时永远领不到）。
      const inFlight = (projectId) =>
        [...tasks.values()].filter(
          (row) =>
            (row.status === 'running' || row.status === 'wait_review') &&
            (projectId === undefined || row.projectId === projectId)
        ).length
      const queued = (await store.listTasks({ status: 'queued' })).slice().reverse()
      // F-106 门控快照一次（对齐 sqlite 版）：依赖未全 done 的候选跳过，留队列不报错，
      // 队首阻塞不会顶死后来的可跑任务。
      const statusById = new Map([...tasks.entries()].map(([id, row]) => [id, row.status]))
      let globalInFlight = inFlight(undefined)
      for (const row of queued) {
        if (globalInFlight >= limits.globalLimit) {return null}
        if (!dependencyGate(row.dependsOn, (id) => statusById.get(id) ?? null).ok) {continue}
        if (inFlight(row.projectId) >= limits.projectLimit) {continue}
        const claimed = await store.transitionTask(row.id, 'running', { actor: 'scheduler.claim' })
        globalInFlight += 1
        return claimed
      }
      return null
    },

    /** @param {string} [projectId] */
    async countActive(projectId) {
      let rows = [...tasks.values()]
      if (projectId !== undefined) {rows = rows.filter((row) => row.projectId === projectId)}
      return { active: rows.filter((row) => ACTIVE_STATUSES.includes(row.status)).length }
    },

    /**
     * 对齐 sqlite 版（F-601）：opts.runId 给事件盖 run 归属，不传 = NULL（不虚造）。
     * D83：opts.dedupKey 同样对齐——撞了返回首行 + `deduped: true`，不再落第二条。
     * 兜底 store 也要有这条闸：sqlite 打不开时生产就跑在这份实现上，只在 sqlite 侧幂等等于没修。
     * @param {string} taskId @param {string} kind @param {object} [payload] @param {{ runId?: string|null, dedupKey?: string|null }} [opts]
     */
    async appendEvent(taskId, kind, payload = null, opts = {}) {
      const row = tasks.get(taskId)
      if (!row) {throw new Error(`appendEvent: 未知任务 ${taskId}`)}
      const events = eventsByTask.get(taskId) ?? new Map()
      const dedupKey =
        typeof opts?.dedupKey === 'string' && opts.dedupKey !== ''
          ? opts.dedupKey.slice(0, 256)
          : null
      if (dedupKey !== null) {
        const key = `${taskId}|${kind}|${dedupKey}`
        const hitId = dedupIndex.get(key)
        if (hitId !== undefined) {
          const existing = events.get(String(hitId))
          if (existing) {return { ...existing, deduped: true }}
        }
        const event = {
          id: ++eventSeq,
          taskId,
          kind,
          payload: payload ?? null,
          at: nowIso(),
          runId: typeof opts?.runId === 'string' && opts.runId !== '' ? opts.runId : null,
          deduped: false
        }
        events.set(String(event.id), event)
        eventsByTask.set(taskId, events)
        dedupIndex.set(key, event.id)
        return event
      }
      const event = {
        id: ++eventSeq,
        taskId,
        kind,
        payload: payload ?? null,
        at: nowIso(),
        runId: typeof opts?.runId === 'string' && opts.runId !== '' ? opts.runId : null
      }
      events.set(String(event.id), event)
      eventsByTask.set(taskId, events)
      return event
    },

    /**
     * 对齐 sqlite creditRunUsage（D83 入账幂等）：本轮高水位单调抬升，同轮重复的 result 加账 0。
     * 内存实现没有 runs 表，用 runId → 已入账高水位的 Map 顶替（runId 缺省时退回增量累加旧语义）。
     * @param {string} taskId @param {string|null} runId @param {{ turns?: number|null, tokens?: number|null }} usage
     */
    async creditRunUsage(taskId, runId, usage = {}) {
      const turns = usageNumber(usage.turns)
      const tokens = usageNumber(usage.tokens)
      if (turns === null && tokens === null) {return { turns: 0, tokens: 0 }}
      if (typeof runId !== 'string' || runId === '') {
        await store.updateUsage(taskId, { turns, tokens })
        return { turns: turns ?? 0, tokens: tokens ?? 0 }
      }
      const charged = chargedByRun.get(runId) ?? { turns: 0, tokens: 0 }
      const turnsDelta = turns === null ? 0 : Math.max(0, turns - charged.turns)
      const tokensDelta = tokens === null ? 0 : Math.max(0, tokens - charged.tokens)
      chargedByRun.set(runId, {
        turns: charged.turns + turnsDelta,
        tokens: charged.tokens + tokensDelta
      })
      if (turnsDelta === 0 && tokensDelta === 0) {return { turns: 0, tokens: 0 }}
      await store.updateUsage(taskId, { turns: turnsDelta, tokens: tokensDelta })
      return { turns: turnsDelta, tokens: tokensDelta }
    },

    /** 对齐 sqlite setEventPayload（D83 launched 补记就地更新）：改不到行返回 null。 */
    async setEventPayload(taskId, eventId, payload) {
      const events = eventsByTask.get(taskId)
      const event = events?.get(String(eventId))
      if (!event) {return null}
      event.payload = payload ?? null
      return { ...event }
    },

    /** 对齐 sqlite countEventDuplicates（D83 重复行读数，全库口径按 task+kind+payload 分组）。 */
    async countEventDuplicates() {
      const counts = new Map()
      let total = 0
      for (const [taskId, events] of eventsByTask) {
        for (const event of events.values()) {
          total += 1
          const key = `${taskId}|${event.kind}|${JSON.stringify(event.payload ?? null)}`
          counts.set(key, (counts.get(key) ?? 0) + 1)
        }
      }
      let rows = 0
      let groups = 0
      let maxCopies = 0
      for (const n of counts.values()) {
        if (n <= 1) {continue}
        groups += 1
        rows += n - 1
        if (n > maxCopies) {maxCopies = n}
      }
      return { groups, rows, maxCopies, total }
    },

    /** @param {string} taskId @param {{ runId?: string|null }} [opts] 同 sqlite 版：runId 只回该 run 的事件 */
    async listEvents(taskId, opts = {}) {
      const events = eventsByTask.get(taskId)
      if (!events) {return []}
      const list = [...events.values()].sort((a, b) => a.id - b.id)
      const runId = typeof opts?.runId === 'string' && opts.runId !== '' ? opts.runId : null
      return runId ? list.filter((event) => event.runId === runId) : list
    },

    /**
     * 对齐 sqlite fleet-store.updateUsage：增量累加（turns_total = COALESCE(turns_total,0)+?），非替换。
     * 护栏钩子（F-302 回合计数）每次只传 { turns: 1 }，替换语义会让计数永远停在 1。
     * @param {string} taskId @param {{ turns?: number|null, tokens?: number|null }} usage
     */
    async updateUsage(taskId, usage = {}) {
      const current = usageByTask.get(taskId) ?? { turns: null, tokens: null }
      const turns = usageNumber(usage.turns)
      const tokens = usageNumber(usage.tokens)
      usageByTask.set(taskId, {
        turns: turns === null ? current.turns : (current.turns ?? 0) + turns,
        tokens: tokens === null ? current.tokens : (current.tokens ?? 0) + tokens
      })
      return usageByTask.get(taskId)
    },

    /** @param {string} taskId */
    async bumpResumedCount(taskId) {
      const row = tasks.get(taskId)
      if (!row) {throw new Error(`bumpResumedCount: 未知任务 ${taskId}`)}
      row.resumedCount += 1
      touch(row)
      return row.resumedCount
    },

    /** @param {string} taskId */
    async getUsage(taskId) {
      return usageByTask.get(taskId) ?? { turns: null, tokens: null }
    },

    /** @param {string} taskId @param {string} kind @param {object} [detail] */
    async recordIntervention(taskId, kind, detail = null) {
      await store.appendEvent(taskId, 'intervention', { kind, ...detail })
    },

    /** @param {string} kind @param {object} [detail] */
    async appendAudit(kind, detail = null) {
      audits.push({ id: ++auditSeq, kind, detail, at: nowIso() })
      return { id: auditSeq }
    },

    /**
     * 对齐 sqlite 版 listAudits（F-406 读通道）：最新优先、按 detail.taskId 过滤、limit 有界
     * （默认 200 / 上限 1000，非正整数一律退回默认，不给无界读开口子）。
     * @param {{ taskId?: string, limit?: number }} [options]
     */
    async listAudits(options = {}) {
      const limit =
        typeof options?.limit === 'number' && Number.isFinite(options.limit) && options.limit >= 1
          ? Math.min(Math.floor(options.limit), 1000)
          : 200
      const taskId =
        typeof options?.taskId === 'string' && options.taskId !== '' ? options.taskId : null
      const rows = taskId ? audits.filter((row) => row.detail?.taskId === taskId) : audits
      return rows
        .slice(-limit)
        .reverse()
        .map((row) => ({ ...row, detail: row.detail ?? null }))
    },

    /** 测试/诊断辅助。 */
    __audits: () => [...audits]
  }
  return store
}

/** @typedef {ReturnType<typeof createInMemoryFleetStore>} FleetStoreLike */
