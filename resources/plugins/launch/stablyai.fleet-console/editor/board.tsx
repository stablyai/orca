/**
 * Fleet 作战地图 —— customEditor `fleet-board` 入口（orca-plugin.json → contributes.customEditors）。
 *
 * ── 真机约束（orca 1.4.295，2026-12 `orca plugin shot --editor` 实测报错 + fork 源码证据）──
 *
 * 实测：editor/board.tsx:51:67: cannot import "react": plugins load without a bundler, so only
 * "orca" and relative files can be imported.
 *
 * 1. editor frame 宿主页只有 `<div id="root"></div><script type="module" src="board.tsx?orca-module">`，
 *    没有 import map、没有任何挂载逻辑
 *    （src/main/plugins/panels/frame-serving/plugin-frame-source-serving.ts:25-28）→
 *    本模块必须自己把 UI 渲染进 #root，加载即执行（文件尾部的自动挂载），入口约定与官方
 *    editor 模板一致：document.createElement + var(--orca-*) 设计 tokens
 *    （src/cli/plugins/authoring/plugin-editor-template.ts:19-25）。
 * 2. 模块解析只有三种结果（src/main/plugins/panels/frame-serving/plugin-frame-module-resolution.ts:31
 *    的 resolvePluginModuleSpecifier）：
 *    - `orca` / `orca/*` → "keep"，留给 import map。但 editor frame 的生成页**没有**这张 map
 *      （只有 components 面板的 declarative host 页有，plugin-declarative-host-document.ts），
 *      所以编辑器里连 `from 'orca'` 都会挂——本文件因此完全不 import 'orca'，API 全走全局
 *      `window.orca`（类型见 plugins/fleet-console/.orca/types/orca-frame/index.d.ts）；
 *    - 相对路径 → 重写成插件内确切文件、按 text/javascript 原样服务（.mjs 不在源码模块扩展名单
 *      PLUGIN_SOURCE_MODULE_EXTENSIONS，src/shared/plugins/frames/plugin-frame-source-modules.ts:3；
 *      MIME 表见 plugin-frame-content-types.ts），模块内部的相对 import 由浏览器按 URL 原生解析。
 *      本文件相对导入 ../shared/fleet-protocol.mjs（无运行时 import）与 ./board-projection.mjs
 *      （只再引 ../shared/fleet-core.mjs，同样无运行时 import）复用契约与投影，链条可整段加载；
 *    - 其余 bare import 一律 refuse —— 即上面 cannot import "react" 的来源。
 * 3. 因此：**零 bare import、零 JSX**。sucrase 固定 `jsxRuntime: 'automatic'`、
 *    `jsxImportSource: 'orca'`（src/main/plugins/source-loading/plugin-source-sucrase-transform.ts:35-36），
 *    任何 JSX 都会生成 `import {jsx} from 'orca/jsx-runtime'`，在编辑器 frame 里同样无法解析。
 *    唯一的 `import type { OrcaFrameApi } from 'orca/frame'` 会被 typescript 转译整体擦除，不进产物。
 *    DOM 全部 createElement/textContent —— title/branch 等 worker 来的字段一律不做 innerHTML，防注入。
 * 4. frame 订阅（orca.on / orca.plugin.on）真机返回的是 Disposable **对象**（Object.freeze({dispose})，
 *    src/shared/plugins/frames/plugin-panel-shell.ts:115 与 plugin-panel-shell-facades.ts 的 listen()），
 *    dispose 按对象/函数两种形状兼容（旧 stub 返回函数）。
 * 5. mount 时调一次 orca.document.get() ack 文档：`orca plugin shot --editor` 等 5s 没等到
 *    editorSubscribed 就报 "never asked for its document"，而 get() 会触发
 *    markDocumentSubscribed（src/shared/plugins/frames/plugin-panel-shell-document.ts:31-34）。
 *
 * 视觉还原 mockups/fleet-board.html：lane 12px / 卡 8px 圆角、lane 头 11px 大写 0.05em 字距、
 * 详情抽屉 380px + scrim；token 全走 CSS 变量（--orca-background/--orca-card/--orca-muted/
 * --orca-muted-foreground/--orca-border/--orca-primary/--orca-foreground/--orca-font-sans/
 * --orca-font-mono）并带模拟稿 RGB 回退。状态色 needs_you 橙 #f97316、running 黄 #facc15、
 * review emerald #10b981、done 减淡 emerald、failed 红 #e40014 留在 done lane 带「失败」badge。
 * D47 起 failed 的颜色按末次迁移原因分：真故障红 #e40014，人工判定（驳回/取消）琥珀 #f59e0b——
 * 状态列只有一个 failed，一律画红就把 46 条里那一半「人做的决定」说成「系统坏了 46 次」。
 *
 * 数据流（shared/fleet-protocol.mjs 契约）：mount → plugin.request(REQUESTS.snapshot) 拉全量；
 * plugin.on(EVENTS.state) 收推送整体替换；orca.on('agent.status.changed') 防抖 500ms 重拉。
 * M1 派发闭环接线：
 * - 工具栏「新建任务」→ 弹层表单（标题/说明/项目/agentKind）→ plugin.request(REQUESTS.createTask)
 *   提交，成功关弹层、失败行内提示；idempotencyKey 每次打开弹层重新生成。
 * F-712「智能派发」（工具栏「新建任务」旁边那颗）：一句话 → plugin.request(REQUESTS.draftTask, {naturalLanguage})
 *   → 成功把草案**预填**进上面那个新建弹层（照旧可改、照旧走 createTask 的校验与 pending_approval 门控）；
 *   解析失败/超时/通道不可用则开**空**弹层 + 顶部一条降级提示，用户原话留在 prompt 里——
 *   理解面只产草案，从不建单，所以它坏了也不影响派发主路。
 *
 * - 卡片按状态挂操作钮（pending_approval: 批准/驳回/取消；running: 暂停/注入/取消；
 *   paused: 续跑/答复/取消 + 有终端记录时「聚焦终端」；wait_review: 通过/驳回/抢救改动/取消；
 *   queued: 取消；failed: 重试/带答复重试/抢救改动；done: 无），走 plugin.request(REQUESTS.action, { action, taskId, payload? })，
 *   失败挂在卡片上行内提示；详情抽屉保留全量操作，输入了答复文本时「续跑」自动走 answer
 *   （terminal.sendText + paused→queued）。所有按钮等快照推送重绘，不本地猜状态。
 * - D46「抢救改动」= fleet.action salvage：把该任务工作树里没提交的活 add+commit 到它自己的分支上
 *   （worker 只读 tasks.worktree_path，不 push、不删树、不改状态；干净则不产生提交，可反复点）。
 *   failed 与 wait_review 给这颗钮，done 不给——done 是人工按当时内容放行的存档态，追加提交会把
 *   「已通过的内容」改掉，worker 侧同样拒绝（口径对齐 SALVAGE_STATUSES）。
 * - 取消不可逆（cancel→failed，worker 侧同时关停已启动终端，口径对齐 worker CANCELLABLE_STATUSES）：
 *   卡片与抽屉同源给两步确认——首点只把按钮武装成「确认取消」（ghost），再点才发 fleet.action
 *   cancel（不带任何注入/答复文本）；任何快照推送、换任务、其它动作都会复位武装态，防误触误伤。
 * - agentKind 映射（worker/orca-runner）：qoder / qoder-cn 原生直传，claude-code → claude 别名，
 *   缺省 qoder。
 * 投影/lane 分组/过滤/搜索/并发计量复用 board-projection.mjs 纯函数，名额口径与
 * 调度器一致（SLOT_STATUSES = running + wait_review；快照带 globalCap 时取 min(globalCap, Σ项目 limit)）。
 * M2 数据契约收尾接线（TaskView.events / snapshot.globalCap，shared/fleet-protocol.mjs）：
 * - 抽屉事件流：task.events 存在且非空时逐条渲染（新→旧；kind 翻译成中文、未知原样、
 *   空 text 只留标签、时间本地 HH:mm）；字段缺省（worker 未实现）或空数组保持单行 lastEvent；
 * - markSeen 接线：打开抽屉时若任务 unseen，fire-and-forget 上报 fleet.action markSeen，
 *   失败静默；清标记靠 worker 推新快照，不本地猜状态；
 * - 名额：snapshot.globalCap 为有限正数时 cap = min(globalCap, Σ项目 limit)，meter title
 *   在全局上限真正压低名额时注明来源。
 * M2 wave2 接线（F-401/F-402/F-503/F-602，契约见 shared/fleet-protocol.mjs）：
 * - diff 分页查看：task.review?.diffStat 存在时，抽屉打开即 plugin.request(REQUESTS.diff, {taskId, page:1})
 *   拉 patch（每页 ≤64KiB），放进可滚动 pre（textContent）；上一页/下一页 + 「第 x/y 页」指示，
 *   端点禁用；worker 返回 {error} 或请求失败都在 diff 区行内提示，不打崩看板；
 * - 聚焦终端（F-503）：task.paneKey（observer 投影最近 'launched' 的 paneKey）存在时抽屉给
 *   「聚焦终端」按钮，走 fleet.action focus（worker 侧 terminal.focus 聚焦终端，不改状态）；
 * - 为什么（F-602）：抽屉打开即 plugin.request(REQUESTS.why) 拉决策链，行格式「HH:mm kind：text」，
 *   加载/错误/空链态都落在 why 区内。
 * F-508 主题对齐（editor 字体半边）：mount 走 host.call('editor.readTypography') 读一次 + 订阅
 * orca.on('editor.typography.changed')，结果写成根节点上的 --fleet-* CSS 变量（family/size/weight/
 * line-height/ligature），看板字体随宿主编辑器设置与 zoom 走；旧宿主（host.has=false 或 frame 没有
 * host 成员）静默退回样式表里的 --orca-font-sans/13px/1.45 兜底，默认观感零差异。
 * E1 GitHub token 一次性注入（M3「一次真实 PR 走通」的唯一合规通道——CLI/argv 注入会把明文写进
 * 进程参数，所以人只能经这里）：
 * - 工具栏 token pill 常驻 fleet.githubTokenStatus 的三态（已配置 / 未配置 / 宿主读失败；
 *   configured=null 绝不塌成「未配置」），点开弹层看长度与写入时间——全是 worker 给的无内容字段；
 * - 注入走 type=password 的一次性输入框 → fleet.setGithubToken：值离开输入框的当场就清 DOM 与
 *   闭包 state（先清后发），不进 storage / console / title / aria-label / placeholder / 错误文案，
 *   形状判定留在 worker/github/token-shape.mjs，前端只拦「空值不给提交」；
 * - 清除走 fleet.clearGithubToken：`cleared:false` 有两种成因——键本来不存在是幂等成功，
 *   「删了但回读还在」必须说成未确认，两者共用一个布尔就会把前者报成失败；清完照样重读状态面；
 * - protection === 'unavailable' 时响亮警示 + 禁用提交：这台机器修好宿主加密存储前重试没有意义。
 * F-705/F-706 板内洞察条（工具栏下方一条，泳道 / 项目树两个视图共用，**不发任何请求**）：
 * - 失败分类聚合：taskFailureView 的 class → FAIL_CLASS_META 的文案，**一个任务只进一格**，
 *   格数之和恒等于可见的 failed 卡数；class=null（读不出原因）单独一格，不并进 'unclassified'；
 * - 队列饥饿：board.starvation / starvationLine 原样复用，不重算措辞；
 * - 吞吐/占用：board.concurrency 的 used/cap 与 usage.turns / usage.tokens 的均值——
 *   usage 是 `number | null`，null 既不分子也不分母，分母随读数一起显示（0 条有数据 = 「无数据」）；
 * - 底座可用性：agentKind 闭集 + 该 kind 在快照里**最近一次落终态**的结局，只有
 *   「未验证 / 最近一次成功 / 最近一次失败」三档。插件侧没有任何宿主可用性通道，所以既不判
 *   「可用」也不判「不可用」，更不把环境事实写进代码——无观测就是未验证。
 * - 指挥输入不新建通道：建单仍是 fleet.createTask 弹层，注入 / 聚焦仍是 fleet.action；
 *   洞察里的失败例子直接开抽屉（抽屉就是注入与聚焦的落点）；协议面数见 shared/fleet-protocol.mjs 头
 *   （T-163 起 16 请求 + 1 事件，第 16 个是智能派发的 draftTask，洞察自己仍一格不新增）。
 * F-708 洞察带折叠：默认折成一行摘要（实测展开态吃掉 780 高里的 290px / 37%）。开关只活在本闭包里，
 * 不持久化、重开编辑器回默认；**折叠是呈现不是筛选**——五格照常算，摘要逐字取自每格 .insight-head，
 * 泳道数 / 卡片数 / 名额一个都不许因为折叠而变。
 * F-707 轮次（run）按需展开（抽屉「轮次」区）：
 * - 轮次只从 observer 已投影的 task.events[].runId 归并去重（新→旧）。字段名是**驼峰**：库列叫
 *   run_id，两套 store 的 listEvents 出口都改了名，读 snake_case 会让板面永远判成「无从分组」而测试照绿；
 * - 按需 = 不新增请求面、不进 snapshot、不预取、不轮询：点了某颗钮才发 fleet.why { taskId, runId }，
 *   链的三态复用抽屉既有的 WhyViewState；
 * - 「列表不全」有两个原因，区里的文案两条都写：只覆盖最近 20 条事件的窗口，加上 D83 的按内容折叠
 *   （同一 kind+正文跨两轮各发一次时，前一轮会整轮从这一列消失）。既不摆「共 N 轮」也不说「全部轮次」；
 * - 带 runId 的链里 source:'audit' 的条目**不属于这一轮**（audit 行无 run 归属，worker 按任务全量并入），
 *   逐条挂「任务级审计」标签 + 一条图例；链里出现板面没有的事件也照实说明，不拿两边条数做差；
 * - runId 全为 null 或整列缺省 → 不给分组，明说「无法按轮次分组」，绝不伪造一个「第 1 轮」。
 * - 会话锚点（S5b 接上 F-707 剩下那一半，仍不新增请求面）：只读 observer 已投影的
 *   `task.events[].sessionId`（只有 launched 行有这一列，且已过调度器那道 D84 闸门），按轮取
 *   **最新满足判据**那条——首轮那条恒 null，取第一条碰到的会把常态读成异常。三档：有锚点（完整 id 进
 *   title）/ 「这一轮还没有可复用的会话锚点」（无头首轮天生拿不到，是真机 44% 的常态）/ 拿不到 run
 *   归属的锚点单列「未归属轮次」。「本来没有」与「D84 判它失效」都投影成 `sessionId: null`，但同一条
 *   launched 行自带的 `task.events[].sessionLost` 分得开它们（S5d）⇒ 失效单列一档念失效，不再混进
 *   那句常态文案；点开链后按 audit kind 数出的那条失效说明**照旧保留**（那是链内行级证据，audit 行
 *   没有 run 归属，仍不归到某一轮，跟关抽屉这一档不是替代关系）；
 * - `session_displaced` 审计里的 anchorSessionId / observedSessionId **本单仍不做**：它们在 audit 行的
 *   detail 里，而 why 链条目被 buildWhyChain 削成 {at,kind,source,text} 4 字段（shared/fleet-protocol.mjs
 *   的 WhyChainEntry 注释钉着），要正式投影得改 why 链形状 + 改那个禁改契约文件 ⇒ 另开单由评审定。
 *   唯一残口是 worker 侧 auditChainText 兜底的紧凑 JSON 文本，解析它既脆弱又会把 paneKey / terminalId
 *   一起抖到屏幕上——本单的实现不依赖那段文本（只按 entry.kind 数条）。
 *   会话层继续只有 observer 已投影的 task.paneKey 与既有「聚焦终端」按钮，不按会话新增任何操作。
 */
import type { OrcaFrameApi } from 'orca/frame'
import { EVENTS, REQUESTS } from '../shared/fleet-protocol.mjs'
import {
  ALL_PROJECTS,
  FAIL_CLASSES,
  FAIL_CLASS_META,
  LINEAGE,
  NO_PROJECT_ID,
  STATUS_LABELS,
  dependencyView,
  formatDuration,
  formatElapsed,
  matchesProjectFilter,
  parentTaskView,
  projectBoard,
  projectTree,
  starvationLine,
  statusIndexById,
  taskFailureView,
  tokenClearReceipt,
  tokenView,
  tokenWriteReceipt
} from './board-projection.mjs'
import { mountTreeCanvas, type TreeCanvasHandle } from './board-tree-dom'
import { buildTokenModal } from './board-token-modal'
import { buildDispatchModal, buildNewTaskModal, type TaskForm } from './board-task-modals'
import { renderInsightBand } from './board-insight-band'
import { el, withTestId } from './board-tree-dom-layout'
import { hostSessionsFootNote, readHostSessions } from './board-host-sessions'
import { BOARD_CSS } from './board-css'
import { buildFrameNotice, createFramePhase, createSnapshotRetry } from './board-frame-phase'
import {
  buildRunAnchorRow,
  buildRunChainBlock,
  buildWhyRow,
  RUN_WINDOW_EVENTS,
  runGroupsOf,
  shortSessionId,
  type WhyViewState
} from './board-run-chain'
import { buildEventRow, cardBodyText, eventLineText, LANE_EMPTY_HINTS } from './board-event-text'
import {
  awaitsOperator,
  BOARD_RECYCLABLE_STATUSES,
  cardActionsFor,
  cardTerminal
} from './board-card-actions'
import {
  dotClass,
  failToneOf,
  kindTierPillClass,
  pillClass,
  tintClass,
  type FailTone
} from './board-status-styles'
import {
  AGENT_KIND_OPTIONS,
  DEFAULT_AGENT_KIND,
  NO_EVIDENCE_CLASS,
  agentKindEvidence,
  applyTypography,
  createRerenderGuard,
  projectChipText,
  type EditorTypographyLike,
  unknownAgentKinds,
  usageInsight
} from './board-rerender-guard'
export {
  AGENT_KIND_OPTIONS,
  AGENT_KIND_TIER_LABELS,
  AGENT_KIND_TIERS,
  DEFAULT_AGENT_KIND,
  NO_EVIDENCE_CLASS,
  agentKindEvidence,
  unknownAgentKinds,
  usageInsight
} from './board-rerender-guard'
export { RUN_WINDOW_EVENTS, runGroupsOf, SESSION_AUDIT_KINDS } from './board-run-chain'
export * from './board-host-env'

/**
 * PRD 4.2 首屏实测落点：两个终点各报一次、互不覆盖，供主会话从真机 window 取数。
 * first-frame-ms = mount → 空态首帧提交；first-data-frame-ms = mount → 第一份含数据快照的下一帧。
 *
 * D75 归因读数（同样各报一次，走同一次帧回调、同一套后台丢弃口径）：
 * - snapshot-rpc-ms = mount 后第一次 fleet.snapshot 发起 → 返回。大 → 主因在桥/RPC 侧。
 * - data-to-frame-ms = 第一份含数据快照 render 提交 → 帧回调真的触发。大 → 主因在合成/帧调度侧。
 * 两者都不含对端等待以外的时间，所以 first-data-frame-ms ≥ 二者之和（见 mountBoard 内注释）。
 */
type BoardMetricsWindow = Window & {
  __fleetBoardFirstFrameMs?: number
  __fleetBoardFirstDataFrameMs?: number
  __fleetBoardSnapshotRpcMs?: number
  __fleetBoardDataToFrameMs?: number
}

/**
 * 允许上报的指标名，必须与 worker/main.mjs 的 BOARD_METRIC_NAMES 白名单逐字一致
 * （不对齐的那条会在 worker 侧抛 name 校验错、静默落不了库）。
 */
type BoardMetricName =
  | 'first-frame-ms'
  | 'first-data-frame-ms'
  | 'snapshot-rpc-ms'
  | 'data-to-frame-ms'

type BoardMetricWindowKey =
  | '__fleetBoardFirstFrameMs'
  | '__fleetBoardFirstDataFrameMs'
  | '__fleetBoardSnapshotRpcMs'
  | '__fleetBoardDataToFrameMs'

/** 一次上报：指标名 + window 落点 + 实测非负整数毫秒（越界由 worker 拒收，这里不夹）。 */
type BoardMetricReading = { name: BoardMetricName; key: BoardMetricWindowKey; ms: number }

/** 真机订阅返回 Disposable 对象（plugin-panel-shell.ts:115），fake/旧 stub 可能返回函数。 */
type Unsubscribe = { dispose(): void } | (() => void)
type PluginEventName = Parameters<OrcaFrameApi['plugin']['on']>[0]
type FrameEventName = Parameters<OrcaFrameApi['on']>[0]

/** 请求失败/worker 未起时兜底用的空快照：首帧即空态「还没有任务」。 */
const EMPTY_SNAPSHOT: FleetSnapshot = { revision: 0, tasks: [], projects: [] }

/** 两步取消的武装态作用域：卡片与抽屉各自独立，避免跨处误确认。 */
type CancelScope = 'card' | 'drawer'

/**
 * fleet.diff 响应在抽屉里的三态（F-401/F-402）：loading / error / ready（pages/page/patch）。
 * 全量重绘模型下异步结果写回闭包再 render；seq 防竞态（翻页/换任务后丢弃过期响应）。
 */
type DiffViewState =
  | { phase: 'loading' }
  | { phase: 'error'; message: string }
  | { phase: 'ready'; pages: number; page: number; lines: number; patch: string }

/**
 * F-405 回收提示在抽屉里的三态：ready 时 message=回收文案（fleet.cleanup 的 {message}），
 * path=worktree 绝对路径（fleet.cleanup 兜底 workspace.list 补出来的，可为 null）。
 */
type CleanupViewState =
  | { phase: 'loading' }
  | { phase: 'error'; message: string }
  | { phase: 'ready'; message: string; path: string | null }

/**
 * 剪贴板复制（F-405 回收路径）：navigator.clipboard 缺席（旧 webview / happy-dom）或被拒
 * （权限、失焦）时给行内回退文案，绝不静默——按钮标签短暂变化后复位，dispose 后复位无副作用。
 */
async function copyToClipboard(text: string, button: HTMLElement): Promise<void> {
  try {
    if (typeof navigator === 'undefined' || typeof navigator.clipboard?.writeText !== 'function') {
      throw new Error('clipboard-unavailable')
    }
    await navigator.clipboard.writeText(text)
    button.textContent = '已复制'
  } catch {
    button.textContent = '复制失败，请手动选择'
  }
  setTimeout(() => {
    button.textContent = '复制路径'
  }, 1600)
}

/** performance.now() 单调毫秒；宿主没有 performance 时返回 null（计时整体放弃，渲染照常）。 */
function readNow(): number | null {
  try {
    return typeof performance === 'undefined' ? null : performance.now()
  } catch {
    return null
  }
}

/** 兼容两种 dispose 形状：真机 Disposable 对象 / 旧 stub 的取消函数。 */
function unsubscribe(subscription: Unsubscribe): void {
  if (typeof subscription === 'function') {
    subscription()
  } else {
    subscription.dispose()
  }
}

/**
 * ── F-705 / F-706 板内洞察的聚合口径（纯函数，只消费 board-projection 的既有投影）────────────
 *
 * 这一格**不发任何请求**：所有输入都是 snapshot.tasks / snapshot.starvation / board.concurrency
 * 已经带出来的东西。分类、文案、饥饿措辞一律走 board-projection 的既有函数，这里只做「收拢成计数」，
 * 所以看板上的洞察数字与卡片徽标不可能两套口径——它们同一次 `taskFailureView` 调用。
 */

/** 一格最多列几条例子，其余收口成「等 N 条」（与 projection 的 STARVATION_HOLDER_LIMIT 同一做法）。 */
const INSIGHT_EXAMPLE_LIMIT = 3

/** FAIL_CLASS_META 按字符串 kind 查（表本身仍是投影里那一张，这里只是收一下索引类型）。 */
const FAIL_CLASS_META_BY_NAME: Readonly<Record<string, { label: string; tone: string }>> =
  FAIL_CLASS_META

type FailureBucket = {
  /** FAIL_CLASSES 之一，或 NO_EVIDENCE_CLASS。 */
  key: string
  /** taskFailureView 的 class；null = 读不出原因那一格。 */
  class: string | null
  label: string
  tone: FailTone
  count: number
  examples: { id: string; label: string }[]
}

/**
 * 任务集合 → 失败分类聚合。铁律由构造保证：**一个任务只进一格**——每格计数只在
 * `taskFailureView` 非 null 时 +1，而它返回 null 的判据就是 `status !== 'failed'`，
 * 所以 `buckets` 的 count 之和恒等于集合里 failed 任务数（测试钉死这条不变量）。
 */
export function failureInsight(tasks: readonly FleetTaskView[]): {
  scanned: number
  failedTotal: number
  buckets: FailureBucket[]
} {
  const byClass = new Map<string, FailureBucket>()
  let noEvidence: FailureBucket | null = null
  let failedTotal = 0
  for (const task of tasks) {
    const view = taskFailureView(task)
    if (view === null) {continue}
    failedTotal += 1
    const key = view.class ?? NO_EVIDENCE_CLASS
    let bucket = view.class === null ? noEvidence : (byClass.get(key) ?? undefined)
    if (bucket === null || bucket === undefined) {
      bucket = {
        key,
        class: view.class ?? null,
        label:
          view.class === null
            ? `${STATUS_LABELS.failed}（读不出原因）`
            : (FAIL_CLASS_META_BY_NAME[view.class]?.label ?? FAIL_CLASS_META.unclassified.label),
        tone: failToneOf(view),
        count: 0,
        examples: []
      }
      if (view.class === null) {noEvidence = bucket}
      else {byClass.set(key, bucket)}
    }
    bucket.count += 1
    if (bucket.examples.length < INSIGHT_EXAMPLE_LIMIT) {
      bucket.examples.push({ id: task.id, label: view.label })
    }
  }
  // 展示顺序固定按 FAIL_CLASSES 声明序（人工判定在前），「读不出原因」永远垫底——
  // 不让 Map 的插入顺序决定屏幕上哪类先出现。
  const buckets: FailureBucket[] = []
  for (const name of FAIL_CLASSES) {
    const bucket = byClass.get(name)
    if (bucket !== undefined) {buckets.push(bucket)}
  }
  if (noEvidence !== null) {buckets.push(noEvidence)}
  return { scanned: tasks.length, failedTotal, buckets }
}

/**
 * 渲染作战地图进 container，返回 dispose（退订全部事件 + 清防抖 timer + 摘除 DOM）。
 * @param container 宿主节点——真机是 frame 宿主页的 #root；测试传自建 div。
 * @param orcaApi 全局 frame API（默认取 `window.orca`；测试注入 makeFakeFrameOrca()）。
 */
/** projectTree 挂在节点上的树侧字段（FleetTaskView 之外的部分）。 */
type TreeFields = {
  claimedParentId: string | null
  lineage: string
  lineageNote: string
  depth: number
  children: unknown[]
  matched: boolean
  visible: boolean
  context: boolean
  dep: ReturnType<typeof dependencyView>
}

/** 项目头行的项目字段（投影侧是 JSDoc any，这里给板面一份能过类型检查的形状）。 */
type TreeProject = {
  id: string
  name: string
  known: boolean
  limit: number | null
  active: number | null
  total: number
  matchedCount: number
}

export function mountBoard(
  container: HTMLElement,
  orcaApi: OrcaFrameApi = (globalThis as { orca?: OrcaFrameApi }).orca as OrcaFrameApi
): () => void {
  // PRD 4.2 计时起点：mount 即本函数入口；两个终点分别见 reportFirstFrameOnce /
  // reportFirstDataFrameOnce（二者共用这个起点，各报一次）。
  const mountedAt = readNow()

  // D30：后台挂载防污染。rAF 在隐藏文档里不排帧，「下一帧」可能等到几十秒后才回来
  //（真机同一份代码 46760ms 与 461ms 差 100 倍）——回调落地时文档往往已转回可见，
  // 只读当下的 document.hidden 拦不住，所以必须记住「计时窗口内是否出现过隐藏」：
  // 挂载即在后台、或窗口内任一时刻被切走，这段掐表量到的都是后台时长，不是渲染时长。
  const ownerDocument = container.ownerDocument
  const visibilityTrackable =
    ownerDocument !== null && typeof ownerDocument.visibilityState === 'string'
  let sawHiddenDuringMeasurement = visibilityTrackable
    ? ownerDocument.visibilityState === 'hidden'
    : false
  const onVisibilityChange = (): void => {
    if (ownerDocument.visibilityState === 'hidden') {sawHiddenDuringMeasurement = true}
  }
  if (visibilityTrackable) {ownerDocument.addEventListener('visibilitychange', onVisibilityChange)}

  // ── 闭包状态：真机 frame 没有 React/HMR，render() 全量重绘是唯一更新路径 ──
  let disposed = false
  let snapshot: FleetSnapshot | null = null
  let filter = { lanes: [] as string[], query: '', projectId: ALL_PROJECTS }
  // F-703 视图切换：lanes = 状态泳道（原口径），tree = 项目树（Project→Task→SubTask）。
  // 两个视图共用上面这一份 filter，切视图不清筛选；折叠是呈现，也不动计数。
  let view: 'lanes' | 'tree' = 'lanes'
  let collapsed: { projects: string[]; tasks: string[] } = { projects: [], tasks: [] }
  // Q4：done 任务默认不上图（原型无 done 档，审批放行后任务从地图消失）。只影响画出来的节点，
  // projectTree 的 counts / visibleCount / contextCount 一个不动。
  let showDone = false
  // F-713：画布实例与它的宿主元素活在闭包里，render() 只把宿主搬进新的板面容器并 update 重绘。
  let treeCanvas: TreeCanvasHandle | null = null
  let treeCanvasHost: HTMLElement | null = null
  // F-708 洞察带折叠：默认收起（实测展开态吃掉 780 高里的 290px）。与项目树折叠同一口径——
  // 只活在本闭包里，不持久化、重开编辑器回默认；翻转只换呈现，五格的数照样算、计数一个不动。
  let insightsOpen = false
  let selectedId: string | null = null
  let injectText = ''
  let actionError: string | null = null
  let debounceTimer: ReturnType<typeof setTimeout> | null = null
  // F-755：帧相位（loading / error / ready）的唯一持有者，判据在 board-frame-phase.ts。
  const frame = createFramePhase()
  const guard = createRerenderGuard()
  // M1 新建任务模态（overlay/scrim 复用抽屉模式；字段值存闭包，重绘后恢复，防推送清空输入）。
  let modalOpen = false
  let modalForm: TaskForm = {
    title: '',
    prompt: '',
    projectId: '',
    agentKind: 'qoder',
    briefPath: '',
    timeoutSec: '',
    maxTurns: '',
    budgetUsd: ''
  }
  // F-723 拆单：一句话拆出的多张草案。splitPlan 是计划本体，modalForm 指到当前那张
  // （同一个对象，改表单就是改计划）；splitIndex = 正在看第几张。单张建单时数组是空的，
  // 弹层就不出翻页那一行——一套表单两种用法，别劈成两个模态。
  let splitPlan: TaskForm[] = []
  let splitIndex = 0
  let modalError: string | null = null
  let creating = false
  // F-712 一句话派发的弹层态。modalNote = 建单弹层顶部那条说明（warn = 降级手填，中性 = 草案已预填）；
  // dispatchSeq = 请求序号：取消或重开后回来的过期响应按序号丢弃，绝不把旧草案盖到新弹层上。
  let modalNote: { text: string; warn: boolean } | null = null
  let dispatchOpen = false
  let dispatchText = ''
  let dispatchThinking = false
  let dispatchNote: string | null = null
  let dispatchSeq = 0
  // M1 卡片快捷动作的行内错误（key 到任务卡；抽屉打开时的错误走 actionError）。
  let cardErrorTaskId: string | null = null
  let cardError: string | null = null
  // 两步取消的武装态：记任务 + 作用域（卡片/抽屉各一）。首点武装，再点才发 cancel；
  // 快照推送、换任务、其它动作都复位，绝不让上一次的确认态留到别的任务/状态上。
  let armedCancel: { taskId: string; scope: CancelScope } | null = null
  // F-106 依赖徽标要跨任务查上游状态，依赖 id ↔ status 的索引每次渲染从最新快照重建
  // （上游 done 了徽标就得当场变色，不能等后端再推一个字段）。
  let statusIndex = new Map<string, string>()

  // M2 wave2：diff 分页查看（F-401/F-402）与 why 溯源（F-602）的抽屉内状态。
  // seq = 请求序号：翻页/换任务后回来的过期响应按序号丢弃，避免旧内容盖到新抽屉上。
  let diffView: DiffViewState | null = null
  let diffSeq = 0
  let whyView: WhyViewState | null = null
  let whySeq = 0
  // F-707 轮次展开：抽屉里**当前点开的那一轮**的链（复用 WhyViewState，不另造加载态）。
  // null = 没展开任何一轮 → 开抽屉只发既有的任务级 fleet.why，一条 run 级的都不发（不预取、不轮询）。
  let runChain: { runId: string; view: WhyViewState } | null = null
  let runChainSeq = 0
  // F-405 回收提示：抽屉「回收」区的数据源（fleet.command → fleet.cleanup 单任务路径）。
  let cleanupView: CleanupViewState | null = null
  let cleanupSeq = 0

  // E1 GitHub token 注入面（M3 的唯一合规注入通道，见 buildTokenModal 的凭据纪律注释）。
  // tokenStatus = fleet.githubTokenStatus 的**无内容**投影（三态/长度/时刻/protection）；
  // tokenDraft 是输入框草稿——它只活在输入框与本闭包里，提交或关弹层即清空，
  // 绝不进 storage、日志、title/aria-label/placeholder，也不进任何可见文本。
  let tokenStatus: ReturnType<typeof tokenView> | null = null
  let tokenStatusNote: string | null = null
  let tokenStatusSeq = 0
  let tokenModalOpen = false
  let tokenDraft = ''
  let tokenSubmitting = false
  let tokenReceipt: ReturnType<typeof tokenWriteReceipt> | null = null
  let tokenError: string | null = null
  // 清除面（fleet.clearGithubToken）的独立状态：它不碰草稿，回执与错误都不许借用注入那一路的槽位，
  // 否则一次清除会把上一条写入回执的语义盖掉（幂等成功被读成「刚写过」）。
  let tokenClearing = false
  let tokenClearResult: ReturnType<typeof tokenClearReceipt> | null = null
  let tokenClearError: string | null = null

  const root = withTestId(el('div', 'fleet-board'), 'fleet-board')
  const styleEl = document.createElement('style')
  styleEl.textContent = BOARD_CSS
  container.appendChild(root)

  const applySnapshot = (next: unknown): void => {
    snapshot = (next ?? null) as FleetSnapshot | null
    // F-755：交出一帧就算连上了——脱离 loading、清错误条（推送帧与拉取同一口径）。
    frame.succeeded()
    // F-755 §1.3：内容与上一帧一字未变就整帧跳过，连 armedCancel 都不复位——没变化就没有状态可复位。
    if (!guard.shouldRender(snapshot, frame)) {return}
    armedCancel = null
    render()
    // 只在「第一份含数据快照」这一次 render 提交后安排报数；空快照继续等下一份。
    if (snapshotHasData(snapshot)) {reportFirstDataFrameOnce()}
  }

  /**
   * worker 推送帧入口。`truncated === true` 的帧是 worker 为塞进 256KiB 而裁过的**局部视图**
   * （非活动任务先被丢，裁到底就是 `tasks: []`），整体替换会把这一帧没带上的行抹掉——这就是
   * 板面按轮询节奏在有数据/空板之间跳闪的来源。所以这类帧只当「该重拉」的触发，数据走 fleet.snapshot
   * （拉取侧不过 fitPost，永远是全量）。不带标记 / 显式 false 才按全量替换；真被删空的库走的是
   * truncated 缺省那条路，清空照常生效。
   * @param {unknown} payload
   */
  const applyPushFrame = (payload: unknown): void => {
    const frame = payload as FleetSnapshot | null
    if (frame && frame.truncated === true) {
      scheduleRefresh()
      return
    }
    applySnapshot(payload)
  }

  // D75 归因读数①：挂载后第一次 fleet.snapshot 的往返毫秒。成功和失败都算——一次等了 3 秒
  // 才 reject 的请求同样是「桥慢」的证据，只是它没交出数据。只记第一次，之后的防抖重拉发生在
  // 首屏窗口之外，混进来就不是首屏的数了。null = 还没返回过（那条读数就不报，别拿 0 冒充）。
  let snapshotRoundTripMs: number | null = null
  const recordSnapshotRoundTrip = (issuedAt: number | null): void => {
    if (snapshotRoundTripMs !== null) {return}
    const returnedAt = readNow()
    if (issuedAt === null || returnedAt === null) {return}
    snapshotRoundTripMs = Math.max(0, Math.round(returnedAt - issuedAt))
  }

  const refresh = async (): Promise<void> => {
    const issuedAt = readNow()
    try {
      const next = await orcaApi.plugin.request(REQUESTS.snapshot)
      recordSnapshotRoundTrip(issuedAt)
      if (disposed) {return}
      retry.succeeded()
      applySnapshot(next)
    } catch (error) {
      recordSnapshotRoundTrip(issuedAt)
      if (disposed) {return}
      // F-755：失败不清屏——旧快照继续渲染，只把错误条叠在顶部，并按 2s→5s→10s 退避重拉一次。
      frame.failed(error)
      retry.failed()
      render()
    }
  }

  /**
   * 防抖重拉：500ms 内的多次触发合成一次 fleet.snapshot，避免事件风暴打爆桥。
   * 两个触发源共用——`agent.status.changed` 与裁过的推送帧（见 applyPushFrame）。
   */
  const scheduleRefresh = (): void => {
    if (debounceTimer !== null) {clearTimeout(debounceTimer)}
    debounceTimer = setTimeout(() => {
      debounceTimer = null
      void refresh()
    }, 500)
  }

  // F-755 §1.2：失败退避重拉。只有 refresh() 这一条取数通道，重试定时器由 dispose 统一收口。
  const retry = createSnapshotRetry((): void => void refresh())

  // ── DOM 构造（每次 render 全量重建；title 等外部字段只走 textContent）──

  const buildCard = (card: FleetTaskView & { lane: string }): HTMLElement => {
    // D47：failed 的红色权重按原因分（人工判定退出红色），分类与文案同源，见 failToneOf 的取舍注释。
    const failure = taskFailureView(card)
    const tone = failToneOf(failure)
    const cardEl = withTestId(
      el('div', `card ${tintClass(card.status, tone)}${card.id === selectedId ? ' selected' : ''}`),
      `card-${card.id}`
    )
    cardEl.setAttribute('role', 'button')
    cardEl.tabIndex = 0
    cardEl.setAttribute('data-status', card.status)
    if (failure !== null && failure.class !== null) {
      cardEl.setAttribute('data-fail-class', failure.class)
    }
    if (card.unseen) {cardEl.setAttribute('data-unseen', 'true')}

    // 未读用左侧色条标记：原来是和状态点并排的小圆点，两个点读不出谁是谁。
    if (card.unseen) {
      const bar = withTestId(el('span', 'unseen-bar'), 'unseen-bar')
      bar.setAttribute('aria-hidden', 'true')
      cardEl.appendChild(bar)
    }

    const head = el('div', 'card-head')
    const title = el('span', `card-title${card.unseen ? ' unseen' : ''}`)
    title.textContent = `${card.id} · ${card.title}`
    head.appendChild(title)
    head.appendChild(el('span', `dot state ${dotClass(card.status, tone)}`))
    cardEl.appendChild(head)

    const bodyText = cardBodyText(card)
    if (bodyText !== '') {
      const body = el('div', 'card-body')
      body.textContent = bodyText
      cardEl.appendChild(body)
    }
    if (card.needsYou?.question) {
      const ask = el('div', 'ask')
      ask.textContent = card.needsYou.question
      cardEl.appendChild(ask)
    }

    const chips = el('div', 'chips-row')
    const pill = withTestId(el('span', `pill ${pillClass(card.status, tone)}`), 'status-pill')
    pill.textContent = STATUS_LABELS[card.status] ?? card.status
    chips.appendChild(pill)
    if (card.agentKind) {
      const kind = el('span', 'mini')
      kind.textContent = card.agentKind
      chips.appendChild(kind)
    }
    const location = card.branch ?? card.worktreeName
    if (location) {
      const spot = el('span', 'mini mono')
      spot.textContent = location
      chips.appendChild(spot)
    }
    if (failure !== null) {
      const failed = withTestId(
        el('span', `mini ${tone === 'human' ? 'mini-fail-human' : 'mini-failed'}`),
        'failed-badge'
      )
      failed.textContent = failure.label
      // class 是闭集枚举、reason 是原文，两者并存才好审计（分类会演进，原文不会）。
      failed.setAttribute('data-fail-class', failure.class ?? 'unknown')
      if (failure.reason !== '') {
        failed.setAttribute('data-reason', failure.reason)
        failed.setAttribute(
          'title',
          failure.actor === ''
            ? `reason=${failure.reason}`
            : `reason=${failure.reason} · actor=${failure.actor}`
        )
      } else {
        failed.setAttribute('title', 'transition 里读不出 reason')
      }
      chips.appendChild(failed)
    }
    // 拆单（F-106）：有上游才挂徽标。全满足 → 「依赖 n」；有未满足 → 「依赖 满足数/n」并转成
    // 等待色（判定与 store.claimNextQueued 同一个 dependencyGate，看板说的「满足」= 调度器真会认领）。
    const deps = dependencyView(card, statusIndex)
    if (deps.total > 0) {
      const badge = withTestId(
        el('span', `mini mini-dep${deps.ok ? '' : ' dep-blocked'}`),
        `dep-badge-${card.id}`
      )
      badge.textContent = deps.badge
      badge.setAttribute('title', deps.rows.map((row) => `${row.id} ${row.label}`).join('、'))
      chips.appendChild(badge)
    }
    cardEl.appendChild(chips)

    // M1 卡片快捷动作：按钮调 fleet.action，成功后 worker 推新快照整体重绘（按钮随最新状态增减）。
    const specs = cardActionsFor(card.status)
    // F-711：需要人工处理的卡（paused / needsYou）补上原型里的「聚焦终端」——判据与抽屉那颗同源
    // （有 paneKey 才给，fleet.action focus 是视图动作不改状态），没终端记录的卡不许摆空钮。
    const cardFocus = awaitsOperator(card) && cardTerminal(card)
    if (specs.length > 0 || cardFocus) {
      const row = withTestId(el('div', 'card-actions'), `card-actions-${card.id}`)
      for (const spec of specs) {
        // 两步取消：武装态只认当前卡片；首态 ghost，确认态转 danger 并换 testid/label。
        const armed = spec.twoStep === true && isCancelArmed(card.id, 'card')
        const label = armed ? '确认取消' : spec.label
        const className = armed ? 'btn danger' : spec.className
        const test = armed ? `${spec.test}-confirm` : spec.test
        const btn = withTestId(el('button', className), `card-${test}-${card.id}`)
        btn.setAttribute('type', 'button')
        btn.setAttribute('aria-label', `${label} ${card.id}`)
        btn.textContent = label
        btn.addEventListener('click', (event) => {
          // 别冒泡到卡片的 openDrawer：点动作按钮 ≠ 打开抽屉。
          event.stopPropagation()
          if (spec.twoStep === true) {
            activateCancel(card.id, 'card')
            return
          }
          if (spec.opensDrawer) {
            openDrawer(card.id)
            return
          }
          void runActionOn(card.id, spec.action)
        })
        row.appendChild(btn)
      }
      if (cardFocus) {
        const focus = withTestId(el('button', 'btn ghost'), `card-focus-${card.id}`)
        focus.setAttribute('type', 'button')
        focus.setAttribute('aria-label', `聚焦终端 ${card.id}`)
        focus.textContent = '聚焦终端'
        focus.addEventListener('click', (event) => {
          event.stopPropagation()
          void runActionOn(card.id, 'focus')
        })
        row.appendChild(focus)
      }
      cardEl.appendChild(row)
    }
    if (cardErrorTaskId === card.id && cardError !== null) {
      const alertEl = withTestId(el('div', 'card-error'), `card-error-${card.id}`)
      alertEl.setAttribute('role', 'alert')
      alertEl.textContent = cardError
      cardEl.appendChild(alertEl)
    }

    const foot = el('div', 'card-foot')
    const elapsed = el('span', 'tabular')
    elapsed.style.marginLeft = 'auto'
    // 还没开跑的任务没有运行时长，别拿 0s 冒充进度。
    const started = card.status !== 'pending_approval' && card.status !== 'queued'
    elapsed.textContent = started ? formatElapsed(card.elapsedMs) : '—'
    foot.appendChild(elapsed)
    cardEl.appendChild(foot)

    cardEl.addEventListener('click', () => openDrawer(card.id))
    cardEl.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {openDrawer(card.id)}
    })
    return cardEl
  }

  /**
   * 并发占用说明（工具栏 meter 与 F-705 吞吐格共用同一句，避免两处各写一遍漂掉）：
   * 名额来源仍只看 board.capSource，口径与 projectBoard 一字未动。
   */
  const occupancyTitle = (board: ReturnType<typeof projectBoard>): string => {
    const { used, cap } = board.concurrency
    let title = `并发占用：运行中 + 待审 ${String(used)} 个 / 名额 ${String(cap)} 个`
    if (board.capSource === 'global') {
      title += `（受全局上限 ${String(snapshot?.globalCap)} 约束）`
    }
    return title
  }

  const buildToolbar = (
    board: ReturnType<typeof projectBoard>,
    tree: ReturnType<typeof projectTree>
  ): HTMLElement => {
    const toolbar = withTestId(el('div', 'toolbar'), 'toolbar')

    // F-703 视图切换：状态泳道 ↔ 项目树。并存而非替换——同一份 filter 两边都吃，
    // 用户在树上找到某条卡后切回泳道，lane/搜索条件还在。
    const switcher = withTestId(el('div', 'view-switch'), 'view-switch')
    switcher.setAttribute('role', 'group')
    switcher.setAttribute('aria-label', '看板视图')
    for (const entry of [
      { id: 'lanes', label: '泳道', title: '按状态看流程（需要你 / 运行中 / 待审 / 排队 / 完成）' },
      { id: 'tree', label: '项目树', title: '按项目看血缘（Project → Task → SubTask）' }
    ] as const) {
      const active = view === entry.id
      const btn = withTestId(el('button', `chip${active ? ' on' : ''}`), `view-${entry.id}`)
      btn.setAttribute('type', 'button')
      btn.setAttribute('aria-pressed', active ? 'true' : 'false')
      btn.setAttribute('title', entry.title)
      btn.textContent = entry.label
      btn.addEventListener('click', () => setView(entry.id))
      switcher.appendChild(btn)
    }
    toolbar.appendChild(switcher)

    // Q4：done 默认不上图，开关只在项目树视图出现（泳道视图的「完成」泳道口径不变）。
    if (view === 'tree') {
      const doneBtn = withTestId(el('button', `chip${showDone ? ' on' : ''}`), 'tree-show-done')
      doneBtn.setAttribute('type', 'button')
      doneBtn.setAttribute('aria-pressed', showDone ? 'true' : 'false')
      doneBtn.setAttribute('title', '默认不上图已完成的任务（审批放行后任务从地图消失）')
      doneBtn.textContent = '显示已完成'
      doneBtn.addEventListener('click', () => toggleShowDone())
      toolbar.appendChild(doneBtn)
    }

    // 并发计量：名额口径与调度器一致（SLOT_STATUSES = running + wait_review；queued 不占名额）。
    // 快照带 globalCap（调度器全局上限）且真正压低名额时，title 注明来源。
    const { used, cap } = board.concurrency
    const meterPct = cap > 0 ? Math.min(100, Math.round((used / cap) * 100)) : 0
    const meter = withTestId(el('div', 'meter'), 'concurrency')
    meter.append('运行中 ')
    const usedEl = el('b', 'tabular')
    usedEl.textContent = frame.countText(String(used))
    meter.appendChild(usedEl)
    meter.append(' / 名额 ')
    const capEl = el('b', 'tabular')
    capEl.textContent = frame.countText(String(cap))
    meter.appendChild(capEl)
    meter.setAttribute('title', occupancyTitle(board))
    const bar = el('span', 'meter-bar')
    const fill = el('i')
    fill.style.width = `${meterPct}%`
    bar.appendChild(fill)
    meter.appendChild(bar)
    toolbar.appendChild(meter)

    // lane 过滤 chips：多选（空数组 = 全部）；计数是未过滤总数。
    for (const lane of board.lanes) {
      const active = filter.lanes.includes(lane.id)
      const chip = withTestId(el('button', `chip${active ? ' on' : ''}`), `lane-chip-${lane.id}`)
      chip.setAttribute('type', 'button')
      chip.setAttribute('aria-pressed', active ? 'true' : 'false')
      chip.addEventListener('click', () => toggleLane(lane.id))
      chip.append(lane.title, ' ')
      const count = el('span', 'count tabular')
      count.textContent = frame.countText(String(board.counts[lane.id] ?? 0))
      chip.appendChild(count)
      toolbar.appendChild(chip)
    }

    const search = withTestId(el('input', 'search'), 'search')
    search.setAttribute('placeholder', '搜索任务 / 分支')
    search.setAttribute('aria-label', '搜索任务 / 分支')
    search.value = filter.query
    search.addEventListener('input', () => {
      filter.query = search.value
      render()
    })
    toolbar.appendChild(search)

    // F-703 项目筛选器：单选「只看某项目」，与上面的 lane 多选、搜索词可叠加。
    // 计数走 tree.counts.byProject（全量口径）——筛掉项目不许把「一共有几条」这个数字也筛小，
    // 否则用户会以为任务消失了。未知项目（projects[] 查不到）照样给一颗 chip，但上屏文本不许
    // 露裸 UUID（F-710：改画「未命名项目 + 短 id」，完整 id 留在 title 里，见 projectChipText）。
    const projects = withTestId(el('div', 'project-filter'), 'project-filter')
    projects.setAttribute('role', 'group')
    projects.setAttribute('aria-label', '项目筛选')
    const allChip = withTestId(
      el('button', `chip${filter.projectId === ALL_PROJECTS ? ' on' : ''}`),
      'project-chip-all'
    )
    allChip.setAttribute('type', 'button')
    allChip.setAttribute('aria-pressed', filter.projectId === ALL_PROJECTS ? 'true' : 'false')
    allChip.setAttribute('title', `全部项目：${String(tree.counts.all)} 条任务`)
    allChip.append('全部项目 ')
    const allCount = el('span', 'count tabular')
    allCount.textContent = frame.countText(String(tree.counts.all))
    allChip.appendChild(allCount)
    allChip.addEventListener('click', () => selectProject(ALL_PROJECTS))
    projects.appendChild(allChip)
    for (const option of tree.projectOptions) {
      const active = filter.projectId === option.id
      const chip = withTestId(
        el('button', `chip project${active ? ' on' : ''}${option.known ? '' : ' unknown'}`),
        `project-chip-${option.id}`
      )
      chip.setAttribute('type', 'button')
      chip.setAttribute('aria-pressed', active ? 'true' : 'false')
      const unnamed = option.name === '' || option.name === option.id
      let title = `项目 ${option.name}：${String(option.total)} 条任务`
      if (unnamed) {title = `未命名项目：${String(option.total)} 条任务 · 完整 id ${option.id}`}
      if (!option.known) {title += '（projects[] 里没有这个项目，按 projectId 兜底成组）'}
      if (option.limit !== null) {title += ` · 名额 ${String(option.limit)}`}
      if (option.active !== null) {title += ` · 活跃 ${String(option.active)}`}
      chip.setAttribute('title', title)
      chip.append(projectChipText(option), ' ')
      const count = el('span', 'count tabular')
      count.textContent = frame.countText(String(option.total))
      chip.appendChild(count)
      chip.addEventListener('click', () => selectProject(active ? ALL_PROJECTS : option.id))
      projects.appendChild(chip)
    }
    toolbar.appendChild(projects)

    // E1：token 状态常驻工具栏（不开弹层也能确认「已配置 / 未配置 / 宿主读失败」），
    // 点开才是注入弹层。title 只摆无内容读数——长度与时刻，永远不含 token。
    const tokenChip = withTestId(
      el('button', `token-chip s-${tokenStatus?.state ?? 'unknown'}`),
      'token-chip'
    )
    tokenChip.setAttribute('type', 'button')
    tokenChip.append('token ')
    const tokenChipState = el('b')
    tokenChipState.textContent = tokenStatus?.label ?? '未读取'
    tokenChip.appendChild(tokenChipState)
    let tokenChipTitle = `GitHub token：${tokenStatus?.label ?? '尚未读取'}`
    if (tokenStatus !== null) {
      tokenChipTitle += ` · 长度 ${tokenStatus.lengthText} · 写入 ${tokenStatus.setAtText === '' ? '—' : tokenStatus.setAtText} · 加密存储 ${tokenStatus.protectionText}`
    }
    if (tokenStatus?.unavailable === true) {
      tokenChipTitle += ' · 本机宿主加密存储不可用，写入会被宿主拒绝'
    }
    tokenChip.setAttribute('title', tokenChipTitle)
    tokenChip.addEventListener('click', () => openTokenModal())
    toolbar.appendChild(tokenChip)

    // M1：新建任务按钮启用 → 模态表单（title/prompt/项目/agentKind）→ fleet.createTask。
    const create = withTestId(el('button', 'btn primary'), 'create-task')
    create.setAttribute('type', 'button')
    create.textContent = '新建任务'
    create.addEventListener('click', () => openNewTaskModal())
    toolbar.appendChild(create)

    // F-712：一句话派发。轻弹层只收一句话，理解出的草案预填进上面那个建单弹层——
    // 真发仍归「新建任务」那条路（校验、门控、幂等键都在 createTask 侧，这里一个都不绕）。
    const smart = withTestId(el('button', 'btn'), 'smart-dispatch')
    smart.setAttribute('type', 'button')
    smart.textContent = '智能派发'
    smart.setAttribute('title', '说一句要做什么，让智能体把它翻成一张建单草案，你确认后再派发')
    smart.addEventListener('click', () => openDispatchModal())
    toolbar.appendChild(smart)

    return toolbar
  }

  /** 模态表单的默认项目：快照第一个项目（没有项目时留空，提交前校验兜底）。 */
  const defaultProjectId = (): string => {
    const projects = Array.isArray(snapshot?.projects) ? snapshot.projects : []
    return projects.length > 0 && typeof projects[0]?.id === 'string' ? projects[0].id : ''
  }

  /**
   * 草案（或任何调用方带来的初值）→ 一份表单值。只认表单认识的键、数字换成 input 用的字符串，
   * 未知 projectId / agentKind 一律回落到默认——草案出自智能体之手，取值域由本面守着，
   * 绝不把幻觉值塞进将提交的表单。F-723 拆单的两条下标边同理：非数字的直接不收，
   * 越界的那条到派发时取不到真 id，边自然落空（与「跳过这张」同一条路径）。
   */
  const formFromDraft = (draft?: Record<string, unknown> | null): TaskForm => {
    const cell = (value: unknown): string => {
      if (typeof value === 'string') {return value.trim()}
      if (typeof value === 'number' && Number.isFinite(value)) {return String(value)}
      return ''
    }
    const projectIds = new Set(
      (Array.isArray(snapshot?.projects) ? snapshot.projects : [])
        .map((project) => (typeof project?.id === 'string' ? project.id : ''))
        .filter((id) => id !== '')
    )
    const projectId = cell(draft?.projectId)
    const agentKind = cell(draft?.agentKind)
    const form: TaskForm = {
      title: cell(draft?.title),
      prompt: cell(draft?.prompt),
      projectId: projectId !== '' && projectIds.has(projectId) ? projectId : defaultProjectId(),
      agentKind: AGENT_KIND_OPTIONS.some((option) => option.value === agentKind)
        ? agentKind
        : DEFAULT_AGENT_KIND,
      briefPath: cell(draft?.briefPath),
      timeoutSec: cell(draft?.timeoutSec),
      maxTurns: cell(draft?.maxTurns),
      budgetUsd: cell(draft?.budgetUsd)
    }
    const parentIndex = draft?.parentIndex
    if (typeof parentIndex === 'number' && Number.isInteger(parentIndex) && parentIndex >= 0) {
      form.parentIndex = parentIndex
    }
    const deps = Array.isArray(draft?.dependsOn)
      ? draft.dependsOn.filter((id): id is number => typeof id === 'number' && id >= 0)
      : []
    if (deps.length > 0) {form.dependsOn = deps}
    return form
  }

  /**
   * 开建单弹层（单张）。`draft` 见 formFromDraft。
   * F-103：不再自己生成随机幂等键——每次开弹层换键等于同 brief 重提必建第二个任务，
   * 改由 worker 按「项目 + 标题 + prompt + brief 路径」派生，双击/重提都收敛到同一任务。
   */
  const openNewTaskModal = (
    draft?: Record<string, unknown> | null,
    note?: { text: string; warn?: boolean } | null
  ): void => {
    modalOpen = true
    tokenModalOpen = false
    dispatchOpen = false
    modalError = null
    modalNote =
      typeof note === 'object' && note !== null
        ? { text: note.text, warn: note.warn === true }
        : null
    splitPlan = []
    splitIndex = 0
    modalForm = formFromDraft(draft)
    render()
  }

  const closeNewTaskModal = (): void => {
    modalOpen = false
    modalError = null
    modalNote = null
    render()
  }

  /**
   * F-723：开拆单确认面。计划非空才走这条路——它和单张建单共用同一套表单与校验，
   * 只是多一行翻页，所以不另起一个模态（两套表单迟早漂成两套口径）。
   */
  const openSplitModal = (
    drafts: Record<string, unknown>[],
    note: { text: string; warn?: boolean }
  ): void => {
    modalOpen = true
    tokenModalOpen = false
    dispatchOpen = false
    modalError = null
    modalNote = { text: note.text, warn: note.warn === true }
    splitPlan = drafts.map((draft) => formFromDraft(draft))
    splitIndex = 0
    modalForm = splitPlan[0]
    render()
  }

  /** 关系行：父与上游都按下标回指清单，读者要的是「第几张」，不是内部 ref。 */
  const splitRelationText = (form: TaskForm): string => {
    const parts: string[] = []
    if (typeof form.parentIndex === 'number') {parts.push(`父任务 #${form.parentIndex + 1}`)}
    if ((form.dependsOn ?? []).length > 0) {
      parts.push(`依赖 #${(form.dependsOn ?? []).map((i) => i + 1).join(' #')}`)
    }
    if (form.skipped === true) {parts.push('已跳过')}
    return parts.join(' · ')
  }

  /** 翻到计划里的第 i 张：modalForm 直接指过去，输入写回的就是计划本身。 */
  const gotoSplitItem = (index: number): void => {
    if (index < 0 || index >= splitPlan.length) {return}
    splitIndex = index
    modalForm = splitPlan[index]
    modalError = null
    render()
  }

  /** 与 worker 侧同一套口径（正数 / 正整数），拦在这里省一次往返与一条失败审计。 */
  const positiveError = (raw: string, label: string, integer: boolean): string | null => {
    if (raw === '') {return null}
    const n = Number(raw)
    if (!Number.isFinite(n) || n <= 0) {return `${label}必须是正数`}
    if (integer && !Number.isInteger(n)) {return `${label}必须是正整数`}
    return null
  }

  /** 建单表单的客户端校验。单张与拆单共用一份，错误文案原样进弹层（拆单时先定位到错的那张）。 */
  const taskFormError = (form: TaskForm): string | null => {
    const title = form.title.trim()
    if (title === '') {return '标题不能为空'}
    if (title.length > 200) {return '标题需在 200 字符以内'}
    if (form.prompt.trim() === '') {return '任务说明（prompt）不能为空'}
    if (form.projectId === '') {return '请选择项目'}
    return (
      positiveError(form.timeoutSec.trim(), '超时秒数', true) ??
      positiveError(form.maxTurns.trim(), '回合上限', true) ??
      positiveError(form.budgetUsd.trim(), '预算 USD', false)
    )
  }

  /**
   * 表单值 → `fleet.createTask` 入参。空着就别发字段：worker 侧对 `briefPath=''` 是按非法入参拒的。
   * `links` 是拆单的两条边已经换成真 id 的部分；取不到 id 的（上游被跳过或还没建）就不发这个键。
   */
  const createTaskParams = (
    form: TaskForm,
    links: { parentTaskId?: string; dependsOn?: string[] }
  ) => {
    const briefPath = form.briefPath.trim()
    const timeoutSec = form.timeoutSec.trim()
    const maxTurns = form.maxTurns.trim()
    const budgetUsd = form.budgetUsd.trim()
    const dependsOn = links.dependsOn ?? []
    return {
      title: form.title.trim(),
      prompt: form.prompt.trim(),
      projectId: form.projectId,
      agentKind: form.agentKind,
      ...(briefPath === '' ? {} : { briefPath }),
      ...(timeoutSec === '' ? {} : { timeoutSec: Number(timeoutSec) }),
      ...(maxTurns === '' ? {} : { maxTurns: Number(maxTurns) }),
      ...(budgetUsd === '' ? {} : { budgetUsd: Number(budgetUsd) }),
      ...(links.parentTaskId === undefined ? {} : { parentTaskId: links.parentTaskId }),
      ...(dependsOn.length === 0 ? {} : { dependsOn })
    }
  }

  /** 提交新建任务：客户端校验 → fleet.createTask → 成功关模态（新任务随 worker 推送出现在看板）。 */
  const submitNewTask = async (): Promise<void> => {
    if (creating) {return}
    if (splitPlan.length > 1) {return submitSplitPlan()}
    const invalid = taskFormError(modalForm)
    if (invalid !== null) {
      modalError = invalid
      render()
      return
    }
    modalError = null
    creating = true
    render()
    try {
      await orcaApi.plugin.request(REQUESTS.createTask, createTaskParams(modalForm, {}))
      if (disposed) {return}
      modalOpen = false
      modalError = null
      modalNote = null
    } catch (error) {
      if (disposed) {return}
      // worker 校验失败：行内提示不崩，模态保持打开可改后重试。
      modalError = error instanceof Error ? error.message : String(error)
    } finally {
      creating = false
      if (!disposed) {render()}
    }
  }

  /**
   * F-723 拆单派发：整份计划先一起校验（错在哪张就翻到哪张），再顺着创建顺序逐张发
   * `fleet.createTask`。worker 已把父与上游排在前面，所以第 i 张的边总能取到已建出的真 id。
   * 任一张失败就当场停：已建的把 id 记在计划项上（重试不重复建），未发的一张不发——
   * 校验与 `pending_approval` 门控一张都不绕（设计文档 §3 硬约束 2）。
   */
  const submitSplitPlan = async (): Promise<void> => {
    const wrong = splitPlan.findIndex(
      (item) =>
        item.skipped !== true && typeof item.taskId !== 'string' && taskFormError(item) !== null
    )
    if (wrong !== -1) {
      gotoSplitItem(wrong)
      modalError = taskFormError(splitPlan[wrong])
      render()
      return
    }
    modalError = null
    creating = true
    render()
    try {
      for (let i = 0; i < splitPlan.length; i += 1) {
        if (disposed) {return}
        const item = splitPlan[i]
        if (item.skipped === true || typeof item.taskId === 'string') {continue}
        const parentTaskId =
          typeof item.parentIndex === 'number' ? splitPlan[item.parentIndex]?.taskId : undefined
        const dependsOn = (item.dependsOn ?? [])
          .map((j) => splitPlan[j]?.taskId)
          .filter((id): id is string => typeof id === 'string')
        const res = (await orcaApi.plugin.request(
          REQUESTS.createTask,
          createTaskParams(item, { parentTaskId, dependsOn })
        )) as { taskId?: unknown } | null
        // 拿不到 id 就断：后面的子任务会连不到父，宁可停下也别静默拆成几棵孤树。
        if (typeof res?.taskId !== 'string' || res.taskId === '') {
          throw new Error(`第 ${i + 1} 张没回任务 id`)
        }
        item.taskId = res.taskId
      }
      if (disposed) {return}
      modalOpen = false
      modalError = null
      modalNote = null
      splitPlan = []
      splitIndex = 0
    } catch (error) {
      if (disposed) {return}
      const made = splitPlan.filter((item) => typeof item.taskId === 'string').length
      modalError = `已创建 ${made} 张，剩下的没发：${error instanceof Error ? error.message : String(error)}`
    } finally {
      creating = false
      if (!disposed) {render()}
    }
  }

  const openDispatchModal = (): void => {
    dispatchOpen = true
    modalOpen = false
    tokenModalOpen = false
    dispatchThinking = false
    dispatchNote = null
    render()
  }

  /** 取消 = 让在途的理解结果作废（序号 +1）。已打的话留着：重来不必再敲一遍。 */
  const closeDispatchModal = (): void => {
    dispatchSeq += 1
    dispatchOpen = false
    dispatchThinking = false
    dispatchNote = null
    render()
  }

  /** 三种降级各说清「为什么没草案」，但都落到同一句话上：请手填。 */
  const dispatchDegradeNote = (error: unknown): string => {
    const reason = typeof error === 'string' ? error : ''
    const label =
      reason === 'timeout'
        ? '理解超时'
        : reason === 'parse_failed'
          ? '没解析出草案'
          : reason === 'run_failed'
            ? '理解会话没跑起来'
            : '原因未知'
    return `智能理解失败（${label}），请手填。`
  }

  /**
   * 一句话 → fleet.draftTask：一条活开**预填**的建单弹层，拆出多张开**拆单确认面**，
   * 失败开**空**弹层 + 顶部降级提示。
   * 三条降级（parse_failed / timeout / run_failed）与「桥直接抛错」在面板看来是同一件事——
   * 没有草案就回手填，而用户已经打出来的原话必须留在 prompt 里（理解面挂了不许顺手吞掉输入）。
   */
  const submitDispatch = async (): Promise<void> => {
    if (dispatchThinking) {return}
    const naturalLanguage = dispatchText.trim()
    if (naturalLanguage === '') {
      dispatchNote = '先说一句要做什么'
      render()
      return
    }
    const seq = ++dispatchSeq
    dispatchThinking = true
    dispatchNote = null
    render()
    let drafts: Record<string, unknown>[] | null = null
    let note = dispatchDegradeNote(null)
    try {
      const res = (await orcaApi.plugin.request(REQUESTS.draftTask, { naturalLanguage })) as {
        drafts?: unknown
        error?: unknown
      } | null
      if (disposed || seq !== dispatchSeq) {return}
      const list = Array.isArray(res?.drafts)
        ? res.drafts.filter(
            (item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object'
          )
        : []
      if (list.length > 0) {drafts = list}
      else {note = dispatchDegradeNote(res?.error)}
    } catch (error) {
      if (disposed || seq !== dispatchSeq) {return}
      note = `智能派发不可用（${error instanceof Error ? error.message : String(error)}），请手填。`
    }
    dispatchThinking = false
    dispatchOpen = false
    if (drafts === null) {
      openNewTaskModal({ prompt: naturalLanguage }, { text: note, warn: true })
      return
    }
    if (drafts.length === 1) {
      openNewTaskModal(drafts[0], { text: '已按你的话预填（智能理解），确认无误再点「创建」。' })
      return
    }
    openSplitModal(drafts, {
      text: `智能理解把这句话拆成 ${drafts.length} 张（已按先后排好）。逐张核完再点创建，仍逐张走校验与审批门控。`
    })
  }

  /**
   * 拉 token 状态（fleet.githubTokenStatus，只读、无入参）。seq 防竞态：弹层重开/重复刷新时
   * 丢弃过期响应。请求失败**不**说成「未配置」——落 'unknown' + 一条行内说明，三态的第三态
   * 就是给这种情况留的（宿主读失败与人还没注入是两件不同的事，混起来会把好机器判成没配）。
   */
  const fetchTokenStatus = async (): Promise<void> => {
    const seq = ++tokenStatusSeq
    try {
      const res = await orcaApi.plugin.request(REQUESTS.githubTokenStatus)
      if (disposed || seq !== tokenStatusSeq) {return}
      tokenStatus = tokenView(res)
      tokenStatusNote = null
    } catch (error) {
      if (disposed || seq !== tokenStatusSeq) {return}
      tokenStatus = tokenView(null)
      tokenStatusNote = error instanceof Error ? error.message : String(error)
    }
    if (!disposed) {render()}
  }

  const openTokenModal = (): void => {
    tokenModalOpen = true
    // 两个弹层互斥（都盖满面板，叠层没有意义）。
    modalOpen = false
    // 理解弹层同样让位：序号 +1 让在途草案回来时直接丢弃，免得它越过 token 面去重建单弹层。
    dispatchOpen = false
    dispatchSeq += 1
    tokenDraft = ''
    tokenError = null
    tokenReceipt = null
    tokenClearResult = null
    tokenClearError = null
    render()
    void fetchTokenStatus()
  }

  /** 关弹层即丢弃未提交的草稿：一次性输入不留第二份拷贝，重开必须重贴。 */
  const closeTokenModal = (): void => {
    tokenModalOpen = false
    tokenDraft = ''
    tokenError = null
    tokenClearResult = null
    tokenClearError = null
    render()
  }

  /**
   * 提交 token（fleet.setGithubToken）。凭据纪律就三条，都在这几行里：
   * ① 值离开输入框的**当场**就清 DOM 与 state（先清后发，请求挂着时明文也已经不在面板里了）；
   * ② 只发 { token } 一个字段，绝不把值拼进任何文案/日志/a11y 属性，本函数也不打任何 console；
   * ③ 形状判定全在 worker（worker/github/token-shape.mjs），前端只做「空值不给提交」这一条最小拦截，
   *    失败就把 worker 给的闭集拒绝原因原样显示——worker 侧已经 redactSecret 过，不含明文。
   */
  const submitGithubToken = async (input: HTMLInputElement | null): Promise<void> => {
    if (tokenSubmitting) {return}
    const value = tokenDraft
    tokenDraft = ''
    if (input !== null) {input.value = ''}
    if (value.trim() === '') {
      tokenError = '先粘贴 GitHub token'
      tokenReceipt = null
      render()
      return
    }
    if (tokenStatus?.unavailable === true) {
      tokenError = '本机宿主加密存储不可用，写入会被宿主拒绝'
      tokenReceipt = null
      render()
      return
    }
    tokenError = null
    tokenReceipt = null
    tokenClearResult = null
    tokenClearError = null
    tokenSubmitting = true
    render()
    try {
      const res = await orcaApi.plugin.request(REQUESTS.setGithubToken, { token: value })
      if (disposed) {return}
      tokenReceipt = tokenWriteReceipt(res)
    } catch (error) {
      if (disposed) {return}
      tokenError = error instanceof Error ? error.message : String(error)
    } finally {
      tokenSubmitting = false
    }
    // 写后要重新读一次状态面：看板说的「已配置」必须来自宿主读数，不是本地猜的提交结果。
    void fetchTokenStatus()
    if (!disposed) {render()}
  }

  /**
   * 清除 token（fleet.clearGithubToken，无入参）。凭据纪律与提交同一条：不拼任何含值的文案，
   * 失败就把 worker 的消息原样显示（worker 侧 delete 前先读过值，抛错时已 redactSecret 过）。
   * `cleared:false` 有两种成因，判据在 tokenClearReceipt 里——键本来不存在是**幂等成功**，
   * 只有「事前确实有、事后没确认没了」才说成未确认，别把前者报成失败。
   */
  const clearGithubToken = async (): Promise<void> => {
    if (tokenClearing || tokenSubmitting) {return}
    tokenError = null
    tokenReceipt = null
    tokenClearError = null
    tokenClearResult = null
    tokenClearing = true
    render()
    try {
      const res = await orcaApi.plugin.request(REQUESTS.clearGithubToken)
      if (disposed) {return}
      tokenClearResult = tokenClearReceipt(res)
    } catch (error) {
      if (disposed) {return}
      tokenClearError = error instanceof Error ? error.message : String(error)
    } finally {
      tokenClearing = false
    }
    // 和写入一样：看板说的「未配置」必须来自状态面重读，不是本地假设清除成功了。
    void fetchTokenStatus()
    if (!disposed) {render()}
  }

  const buildDrawer = (task: FleetTaskView): DocumentFragment => {
    const fragment = document.createDocumentFragment()

    const scrim = withTestId(el('div', 'scrim'), 'scrim')
    scrim.addEventListener('click', closeDrawer)
    fragment.appendChild(scrim)

    const drawer = withTestId(el('aside', 'detail'), 'drawer')
    drawer.setAttribute('role', 'dialog')
    drawer.setAttribute('aria-label', `任务详情 ${task.id}`)

    const head = el('div', 'detail-head')
    const headRow = el('div', 'detail-head-row')
    const drawerTitle = el('div', 'detail-title')
    drawerTitle.textContent = `${task.id} · ${task.title}`
    const closeTop = withTestId(el('button', 'btn ghost'), 'drawer-close')
    closeTop.setAttribute('type', 'button')
    closeTop.setAttribute('aria-label', '关闭详情')
    closeTop.textContent = '关闭'
    closeTop.addEventListener('click', closeDrawer)
    headRow.append(drawerTitle, closeTop)
    head.appendChild(headRow)
    const meta = el('div', 'detail-meta')
    // D47：抽屉的分色跟卡片同一判据（同一个 taskFailureView），两边不许一个红一个琥珀。
    const drawerFailure = taskFailureView(task)
    const metaPill = el('span', `pill ${pillClass(task.status, failToneOf(drawerFailure))}`)
    metaPill.textContent = STATUS_LABELS[task.status] ?? task.status
    meta.appendChild(metaPill)
    if (task.agentKind) {
      const kind = el('span', 'mini')
      kind.textContent = task.agentKind
      meta.appendChild(kind)
    }
    const location = task.branch ?? task.worktreeName
    if (location) {
      const spot = el('span', 'mini mono')
      spot.textContent = location
      meta.appendChild(spot)
    }
    if (task.base) {
      const base = el('span', 'mini mono')
      base.textContent = `base ${task.base}`
      meta.appendChild(base)
    }
    if (task.review?.prUrl) {
      const pr = el('span', 'mini mono')
      pr.textContent = task.review.prUrl
      meta.appendChild(pr)
    }
    head.appendChild(meta)
    drawer.appendChild(head)

    const body = el('div', 'detail-body')

    const statRow = el('div', 'stat-row')
    const stat = (id: string, value: string, label: string): void => {
      const cell = withTestId(el('div', 'stat'), id)
      const valueEl = el('b', 'tabular')
      valueEl.textContent = value
      const labelEl = el('span')
      labelEl.textContent = label
      cell.append(valueEl, labelEl)
      statRow.appendChild(cell)
    }
    stat('stat-duration', formatDuration(task.elapsedMs), '运行时长')
    stat('stat-turns', task.usage.turns == null ? '—' : String(task.usage.turns), 'turns')
    stat('stat-tokens', task.usage.tokens == null ? '—' : String(task.usage.tokens), 'tokens')
    stat('stat-diff', task.review?.diffStat ?? '—', '改动')
    body.appendChild(statRow)

    // 拆单（F-106）：依赖区。只在有上游或有父任务时出现，没有就别摆空面板。
    // 行数据来自 dependencyView（上游 id ↔ 状态从整张快照建索引，上游卡可能在别的 lane），
    // 判定口径与 worker 的认领门控一致：未全部 done 时这里写「等待中」，调度器也确实不会认领。
    const drawerDeps = dependencyView(task, statusIndex)
    const drawerParent = parentTaskView(task, statusIndex)
    if (drawerDeps.total > 0 || drawerParent !== null) {
      const depSection = el('div')
      const depLabel = el('div', 'section-label')
      depLabel.textContent = '依赖'
      depSection.appendChild(depLabel)
      const list = withTestId(el('div', 'dep-list'), 'dep-list')
      if (drawerParent !== null) {
        const row = withTestId(el('div', 'dep-row'), `dep-parent-${drawerParent.id}`)
        const idEl = el('span', 'dep-id')
        idEl.textContent = drawerParent.id
        const statusEl = el('span', 'dep-status')
        statusEl.textContent = `父任务 · ${drawerParent.label}`
        row.append(idEl, statusEl)
        list.appendChild(row)
      }
      if (drawerDeps.total > 0) {
        const summary = withTestId(el('div', 'dep-row'), 'dep-summary')
        const summaryText = el('span', 'dep-status')
        summaryText.textContent = drawerDeps.ok
          ? `上游 ${drawerDeps.total} 条已完成，等调度器派发`
          : `上游 ${drawerDeps.total} 条仅完成 ${drawerDeps.satisfied} 条，未全部完成前不会被认领`
        summary.appendChild(summaryText)
        list.appendChild(summary)
        for (const row of drawerDeps.rows) {
          const rowEl = withTestId(el('div', 'dep-row'), `dep-item-${row.id}`)
          const idEl = el('span', 'dep-id')
          idEl.textContent = row.id
          const statusEl = el('span', 'dep-status')
          statusEl.textContent = row.label
          const mark = el('span', row.satisfied ? 'dep-ok' : 'dep-wait')
          mark.textContent = row.satisfied ? '已完成' : '等待中'
          rowEl.append(idEl, statusEl, mark)
          list.appendChild(rowEl)
        }
      } else {
        // 只有父任务：说明血缘不构成门控，免得用户以为「有父任务就要等父任务」。
        const note = withTestId(el('div', 'dep-row'), 'dep-summary')
        const noteText = el('span', 'dep-status')
        noteText.textContent = '仅血缘关系（从上面那条拆出来），不阻塞派发'
        note.appendChild(noteText)
        list.appendChild(note)
      }
      depSection.appendChild(list)
      body.appendChild(depSection)
    }

    const eventsSection = el('div')
    const eventsLabel = el('div', 'section-label')
    eventsLabel.textContent = '事件流'
    eventsSection.appendChild(eventsLabel)
    const timeline = withTestId(el('div', 'events'), 'timeline')
    // worker 推了结构化 events（新→旧，≤20 条）就逐条渲染；字段缺省（worker 未实现）或
    // 空数组保持现状：单行 lastEvent（eventLineText 已处理 kind 翻译）。
    const events = Array.isArray(task.events) && task.events.length > 0 ? task.events : null
    if (events === null) {
      const eventLine = el('div', 'event')
      const msg = el('span', 'msg')
      msg.textContent = eventLineText(task.lastEvent)
      eventLine.appendChild(msg)
      timeline.appendChild(eventLine)
    } else {
      for (const event of events) {timeline.appendChild(buildEventRow(event))}
    }
    eventsSection.appendChild(timeline)
    body.appendChild(eventsSection)

    // ── F-707 轮次（run）按需展开 ─────────────────────────────────────────────
    // 轮次只从板面已有的 task.events 归并，不新增请求面、不进 snapshot、不预取：
    // 点了某一颗钮才发 fleet.why { taskId, runId }。链的三态复用抽屉既有的 WhyViewState。
    const runs = runGroupsOf(task.events)
    const runSection = el('div')
    const runLabel = el('div', 'section-label')
    runLabel.textContent = '轮次'
    runSection.appendChild(runLabel)
    const runBox = withTestId(el('div', 'runs'), 'runs')
    if (runs.groups.length > 0) {
      // 两条「列表不全」的原因都要写明：20 条窗口 + D83 内容折叠（后者会让一整轮从这份列表里消失）。
      const note = withTestId(el('div', 'run-note'), 'runs-note')
      note.textContent =
        `这里只列最近 ${RUN_WINDOW_EVENTS} 条事件里出现过的轮次，更早的轮次看不到；` +
        '事件流又按「同一 kind + 同一正文只留最新一条」折叠过，同一内容跨两轮各发一次时前面那一轮会整轮消失，' +
        '所以这一列可能比实际轮次少。不摆轮次总数——那个数板面无从证实。'
      runBox.appendChild(note)
      const list = withTestId(el('div', 'run-list'), 'run-list')
      for (const group of runs.groups) {
        const active = runChain?.runId === group.runId
        const btn = withTestId(el('button', 'btn ghost mono'), `run-${group.runId}`)
        btn.setAttribute('type', 'button')
        btn.setAttribute('aria-expanded', active ? 'true' : 'false')
        btn.setAttribute('aria-label', `${active ? '收起' : '展开'}轮次 ${group.runId} 的决策链`)
        btn.textContent = `轮 ${group.runId}`
        btn.addEventListener('click', () => toggleRunChain(task.id, group.runId))
        // S5b：锚点接在同一颗钮后面（不新开一段 UI、不多一次请求——它来自已在手上的 task.events）。
        const row = withTestId(el('div', 'run-row'), `run-row-${group.runId}`)
        row.append(btn, buildRunAnchorRow(group))
        list.appendChild(row)
      }
      runBox.appendChild(list)
      const anchorNote = withTestId(el('div', 'run-note'), 'runs-anchor-note')
      anchorNote.textContent =
        '锚点只从 launched 的 payload.sessionId 投影（已过调度器那道 D84 闸门），取的是这一轮最新一条满足判据的；' +
        '无头首轮派发天生拿不到会话 id，所以「还没有可复用的会话锚点」是常态而不是异常。' +
        '被 D84 判失效的那一轮不混进这句常态：同一行 payload 上的 sessionLost 让它单列一档念失效（S5d）。' +
        '点开链若带会话失效审计，链里仍另给一条——那是 audit 的行级证据，audit 行没有 run 归属，不归到某一轮。'
      runBox.appendChild(anchorNote)
      if (runChain !== null) {runBox.appendChild(buildRunChainBlock(runChain))}
    } else {
      const note = withTestId(el('div', 'run-note ungroupable'), 'runs-ungroupable')
      note.textContent =
        runs.ungroupable === 'no-events'
          ? '无法按轮次分组：板面没有这个任务的事件流。'
          : runs.ungroupable === 'unknown'
            ? '无法按轮次分组：快照没带事件的轮次归属，这一列无从得知。'
            : '无法按轮次分组：这些事件都没有轮次归属。'
      runBox.appendChild(note)
    }
    // 有可用锚点却归不进任何一轮（launched 没带 run 归属）→ 照实说明，不许静默丢掉。
    if (runs.unattributed.length > 0) {
      const orphan = withTestId(el('div', 'run-note ungroupable'), 'runs-unattributed')
      orphan.textContent =
        `未归属轮次：${runs.unattributed.length} 个会话锚点归不进上面任何一轮` +
        `（这些 launched 拿不到 run 归属）：${runs.unattributed.map(shortSessionId).join('、')}`
      orphan.setAttribute('title', runs.unattributed.join('\n'))
      runBox.appendChild(orphan)
    }
    runSection.appendChild(runBox)
    body.appendChild(runSection)

    // 为什么（F-602）：抽屉打开即拉决策链（fetchWhy），这里只画当前状态；行 = HH:mm kind：text，
    // 新→旧 ≤100 条，只读溯源不设操作。加载/错误/空链态都落在 why 区内。
    const whySection = el('div')
    const whyLabel = el('div', 'section-label')
    whyLabel.textContent = '为什么'
    whySection.appendChild(whyLabel)
    const why = withTestId(el('div', 'events'), 'why')
    const currentWhy = whyView
    if (currentWhy === null || currentWhy.phase === 'loading') {
      const loading = withTestId(el('div', 'event'), 'why-loading')
      const msg = el('span', 'msg')
      msg.textContent = '加载中…'
      loading.appendChild(msg)
      why.appendChild(loading)
    } else if (currentWhy.phase === 'error') {
      const error = withTestId(el('div', 'event'), 'why-error')
      error.setAttribute('role', 'alert')
      const msg = el('span', 'msg')
      msg.textContent = currentWhy.message
      error.appendChild(msg)
      why.appendChild(error)
    } else if (currentWhy.chain.length === 0) {
      const empty = withTestId(el('div', 'event'), 'why-empty')
      const msg = el('span', 'msg')
      msg.textContent = '暂无记录'
      empty.appendChild(msg)
      why.appendChild(empty)
    } else {
      for (const entry of currentWhy.chain) {why.appendChild(buildWhyRow(entry))}
    }
    whySection.appendChild(why)
    body.appendChild(whySection)

    // 没有改动统计就不摆一个空的 diff 面板（更不摆实现说明当内容）。有 diffStat 时是分页
    // 查看器（F-401/F-402）：数据在 openDrawer 时异步拉（fetchDiffPage），页内 patch ≤64KiB，
    // 上一页/下一页在端点禁用，指示「第 x/y 页」；worker {error} / 请求失败行内提示。
    if (task.review?.diffStat) {
      const diffSection = el('div')
      const diffLabel = el('div', 'section-label')
      diffLabel.textContent = 'diff'
      diffSection.appendChild(diffLabel)
      const diff = withTestId(el('div', 'diff'), 'diff')
      const diffHead = el('div', 'diff-head')
      const diffStat = el('span', 'diff-stat')
      diffStat.textContent = task.review.diffStat
      diffHead.appendChild(diffStat)
      const currentDiff = diffView
      if (currentDiff !== null && currentDiff.phase === 'ready') {
        const nav = el('div', 'diff-nav')
        const prev = withTestId(el('button', 'btn ghost'), 'diff-prev')
        prev.setAttribute('type', 'button')
        prev.setAttribute('aria-label', '上一页 diff')
        prev.textContent = '上一页'
        if (currentDiff.page <= 1) {prev.setAttribute('disabled', 'disabled')}
        prev.addEventListener('click', () => void fetchDiffPage(task.id, currentDiff.page - 1))
        const indicator = withTestId(el('span', 'tabular'), 'diff-page')
        indicator.textContent = `第 ${currentDiff.page}/${currentDiff.pages} 页`
        const next = withTestId(el('button', 'btn ghost'), 'diff-next')
        next.setAttribute('type', 'button')
        next.setAttribute('aria-label', '下一页 diff')
        next.textContent = '下一页'
        if (currentDiff.page >= currentDiff.pages) {next.setAttribute('disabled', 'disabled')}
        next.addEventListener('click', () => void fetchDiffPage(task.id, currentDiff.page + 1))
        nav.append(prev, indicator, next)
        diffHead.appendChild(nav)
      }
      diff.appendChild(diffHead)
      if (currentDiff === null || currentDiff.phase === 'loading') {
        const loading = withTestId(el('div', 'diff-note'), 'diff-loading')
        loading.textContent = '加载中…'
        diff.appendChild(loading)
      } else if (currentDiff.phase === 'error') {
        const error = withTestId(el('div', 'diff-note action-error'), 'diff-error')
        error.setAttribute('role', 'alert')
        error.textContent = currentDiff.message
        diff.appendChild(error)
      } else {
        const patch = withTestId(el('pre', 'diff-patch'), 'diff-patch')
        patch.textContent = currentDiff.patch !== '' ? currentDiff.patch : '（空 diff）'
        diff.appendChild(patch)
      }
      diffSection.appendChild(diff)
      body.appendChild(diffSection)
    }

    // F-405 回收区：仅 done/failed 摆（口径见 BOARD_RECYCLABLE_STATUSES）。内容与
    // fleet.cleanup 单任务同源（worker/surface/cleanup.mjs）：提示文案 + worktree 绝对
    // 路径（store 行缺 path 时 worker 已用 workspace.list 兜底）+ 复制按钮。
    if (BOARD_RECYCLABLE_STATUSES.has(String(task.status))) {
      const cleanupSection = el('div')
      const cleanupLabel = el('div', 'section-label')
      cleanupLabel.textContent = '回收'
      cleanupSection.appendChild(cleanupLabel)
      const cleanupBox = withTestId(el('div'), 'cleanup')
      const currentCleanup = cleanupView
      if (currentCleanup === null || currentCleanup.phase === 'loading') {
        const loading = withTestId(el('div', 'diff-note'), 'cleanup-loading')
        loading.textContent = '查询回收提示中…'
        cleanupBox.appendChild(loading)
      } else if (currentCleanup.phase === 'error') {
        const error = withTestId(el('div', 'diff-note action-error'), 'cleanup-error')
        error.setAttribute('role', 'alert')
        error.textContent = currentCleanup.message
        cleanupBox.appendChild(error)
      } else {
        const hint = withTestId(el('div', 'event'), 'cleanup-hint')
        hint.textContent = currentCleanup.message
        cleanupBox.appendChild(hint)
        if (currentCleanup.path !== null) {
          const pathRow = el('div', 'event')
          const pathEl = withTestId(el('code', 'tabular'), 'cleanup-path')
          pathEl.textContent = currentCleanup.path
          pathRow.appendChild(pathEl)
          const copy = withTestId(el('button', 'btn ghost'), 'cleanup-copy')
          copy.setAttribute('type', 'button')
          copy.setAttribute('aria-label', '复制 worktree 路径')
          copy.textContent = '复制路径'
          const pathSnapshot = currentCleanup.path
          copy.addEventListener('click', () => void copyToClipboard(pathSnapshot, copy))
          pathRow.appendChild(copy)
          cleanupBox.appendChild(pathRow)
        }
      }
      cleanupSection.appendChild(cleanupBox)
      body.appendChild(cleanupSection)
    }

    if (actionError) {
      const alertEl = withTestId(el('div', 'action-error'), 'action-error')
      alertEl.setAttribute('role', 'alert')
      alertEl.textContent = actionError
      body.appendChild(alertEl)
    }
    drawer.appendChild(body)

    // 抽屉动作与卡片同源（cardActionsFor）：只给当前状态合法的动作，避免一排点不动的按钮。
    // 聚焦终端（F-503）：task.paneKey（observer 投影最近 'launched' 的 paneKey）存在就给，
    // 不挑状态（done/failed 也常要回看终端）；worker 侧没有可用终端记录时返回清晰错误。
    const specs = cardActionsFor(task.status)
    const hasPaneKey = cardTerminal(task)
    if (specs.length > 0 || hasPaneKey) {
      const foot = el('div', 'detail-foot')
      if (specs.some((spec) => spec.action === 'inject' || spec.action === 'resume')) {
        const inject = withTestId(el('input', 'search inject'), 'inject-input')
        inject.setAttribute(
          'placeholder',
          task.status === 'paused' ? '答复文本（留空则直接续跑）' : '注入文本'
        )
        inject.setAttribute('aria-label', '注入答复文本')
        inject.value = injectText
        // 打字不重绘：保住光标；下一次 render 用最新 injectText 重建。
        inject.addEventListener('input', () => {
          injectText = inject.value
        })
        foot.appendChild(inject)
      }
      for (const spec of specs) {
        // 两步取消与卡片同源：武装态按抽屉作用域判定，首态 ghost、确认态 danger。
        const armed = spec.twoStep === true && isCancelArmed(task.id, 'drawer')
        const label = armed ? '确认取消' : spec.label
        const className = armed ? 'btn danger' : spec.className
        const test = armed ? `${spec.test}-confirm` : spec.test
        const btn = withTestId(el('button', className), `action-${test}`)
        btn.setAttribute('type', 'button')
        btn.setAttribute('aria-label', `${label} ${task.id}`)
        btn.textContent = label
        btn.addEventListener('click', () => {
          // 两步取消：首点只武装，再点才发 cancel——绝不带注入/答复文本。
          if (spec.twoStep === true) {
            activateCancel(task.id, 'drawer')
            return
          }
          const text = injectText.trim()
          if (spec.action === 'inject') {
            if (text === '') {
              actionError = '先输入要注入的文本'
              render()
              return
            }
            void runAction('inject', { text })
            return
          }
          // answer 必须带文本（worker 按 terminal.sendText 的 1..4096 校验 payload.text）：空文本
          // 点「答复」只会换回一条报错，所以与注入同一句提示、不发请求。
          if (spec.action === 'answer') {
            if (text === '') {
              actionError = '先输入要答复的文本'
              render()
              return
            }
            void runAction('answer', { text })
            return
          }
          // 带答复续跑：输入了文本走 answer（terminal.sendText + paused→queued），否则纯 resume。
          if (spec.action === 'resume' && text !== '') {
            void runAction('answer', { text })
            return
          }
          void runAction(spec.action)
        })
        foot.appendChild(btn)
      }
      if (hasPaneKey) {
        const focusBtn = withTestId(el('button', 'btn ghost'), 'action-focus')
        focusBtn.setAttribute('type', 'button')
        focusBtn.setAttribute('aria-label', `聚焦终端 ${task.id}`)
        focusBtn.textContent = '聚焦终端'
        focusBtn.addEventListener('click', () => void runAction('focus'))
        foot.appendChild(focusBtn)
      }
      drawer.appendChild(foot)
    }

    fragment.appendChild(drawer)
    return fragment
  }

  /** 空态引导横幅（泳道与树两个视图共用，都摆在板面之上）。 */
  const buildEmptyBanner = (): HTMLElement => {
    const banner = el('div', 'empty-banner')
    const label = withTestId(el('span', 'empty-label'), 'empty')
    label.textContent = '还没有任务'
    const hint = el('span', 'empty-hint')
    hint.textContent = '新建任务并批准后，调度器会自动派发 agent。'
    const create = withTestId(el('button', 'btn primary'), 'empty-create')
    create.setAttribute('type', 'button')
    create.textContent = '新建任务'
    create.addEventListener('click', () => openNewTaskModal())
    banner.append(label, hint, create)
    return banner
  }

  /** 抽屉挂载：选中任务始终从**全量** tasks 里找，视图切换与筛选都不影响已打开的抽屉。 */
  const appendSelectedDrawer = (wrap: HTMLElement, tasks: FleetTaskView[]): void => {
    const selected =
      selectedId === null ? null : (tasks.find((task) => task.id === selectedId) ?? null)
    if (selected) {wrap.appendChild(buildDrawer(selected))}
  }

  /** 血缘徽标的短标签（长句在 title 里，见 projectTree 的 lineageNote）。 */
  const LINEAGE_SHORT: Record<string, string> = {
    [LINEAGE.orphan]: '孤儿',
    [LINEAGE.self]: '自引用',
    [LINEAGE.cycle]: '成环',
    [LINEAGE.cross]: '跨项目父',
    [LINEAGE.unknown]: '血缘未知'
  }

  /**
   * F-713 项目树（纯 Canvas 版）：布局 / 连线 / 节点全画在一张画布上，DOM 只留断边提示与
   * 底部摘要两行。160 条任务补齐泳道卡口径后的行高放不进 DOM 滚动容器，画布靠缩放平移浏览。
   *
   * 画布实例活在闭包里、跨 render 复用：快照推送只 `update` 重排重绘，绝不销毁重建——
   * 折叠、缩放、平移这些视图状态存在渲染器内，重建会把用户正看着的那一格弹回原点。
   */
  const treeAreaFor = (tree: ReturnType<typeof projectTree>): HTMLElement => {
    const area = withTestId(el('div', 'tree'), 'tree')
    if (tree.anomalies.length > 0) {
      const note = withTestId(el('div', 'tree-note'), 'tree-anomalies')
      const shown = tree.anomalies.slice(0, 3)
      const rest = tree.anomalies.length - shown.length
      const parts = shown.map(
        (entry) => `${entry.taskId || '—'} ${LINEAGE_SHORT[entry.kind] ?? entry.kind}`
      )
      note.textContent = `血缘断边 ${String(tree.anomalies.length)} 条：${parts.join(' / ')}${
        rest > 0 ? ` 等 ${String(rest)} 条` : ''
      }`
      note.setAttribute('title', note.textContent)
      area.appendChild(note)
    }
    if (tree.projects.length === 0) {
      const hint = el('div', 'lane-hint')
      hint.textContent = '快照里没有项目可成组'
      area.appendChild(hint)
    } else if (tree.visibleCount === 0) {
      const hint = withTestId(el('div', 'lane-hint'), 'tree-empty')
      hint.textContent = '没有匹配的任务'
      area.appendChild(hint)
    }
    if (treeCanvasHost === null || treeCanvas === null) {
      const host = el('div', 'tree-canvas-wrap')
      treeCanvasHost = host
      treeCanvas = mountTreeCanvas(
        host,
        snapshot ?? EMPTY_SNAPSHOT,
        tree,
        {
          // 点节点开抽屉：与树行 / 泳道卡同一个 openDrawer（含 markSeen 与抽屉侧的请求面）。
          onNodeClick: (taskId) => openDrawer(taskId),
          onOpenDrawer: (taskId) => openDrawer(taskId),
          onToggleCollapse: (kind, id) => toggleCollapse(kind, id),
          onAction: (taskId, action) => {
            void runActionOn(taskId, action)
          },
          onArmCancel: (taskId) => activateCancel(taskId, 'card'),
          // 操作区与依赖徽标必须与泳道卡同源：同一份 cardActionsFor / 同一份 armedCancel 作用域。
          actionSpecsFor: (status) => cardActionsFor(status),
          cancelArmed: (taskId) => isCancelArmed(taskId, 'card'),
          failureToneFor: (task) => failToneOf(taskFailureView(task as FleetTaskView)),
          // 事件正文走卡片的 D64 判定（人话放行、机器令牌与宿主环境泄露剔除），不在画布侧重写一遍。
          describeEvent: (task) => cardBodyText(task as FleetTaskView)
        },
        { collapsed, showDone }
      )
    } else {
      treeCanvas.update(snapshot ?? EMPTY_SNAPSHOT, tree, { collapsed, showDone })
    }
    treeCanvas.setSelected(selectedId)
    area.appendChild(treeCanvasHost)
    const foot = withTestId(el('div', 'tree-foot'), 'tree-summary')
    foot.textContent =
      `命中 ${String(tree.visibleCount)} / 共 ${String(tree.counts.all)} 条 · ` +
      `上下文 ${String(tree.contextCount)} 条 · 依赖边 ${String(tree.edges.length)} 条${ 
      // F-724：读到了才加这一段（缺省 = 没读到，不许拿「未纳管 0」冒充）。
      hostSessionsFootNote(readHostSessions(snapshot)) 
      } · 滚轮缩放 · 拖拽平移`
    area.appendChild(foot)
    return area
  }

  // ── F-705 / F-706 洞察条（板内只读聚合；全部来自既有 snapshot + 既有投影）──

  /**
   * lane 卡的项目收口（F-703 既有口径，逐字搬过来，不改判定）：项目筛选只影响**可见卡**，
   * 不动 counts / 泳道分组 / 并发名额。洞察格与泳道共用这一个函数，所以「洞察失败数 = 屏上
   * 可见的失败卡数」是构造出来的恒等，不靠两边各写一遍过滤条件。
   */
  const laneCardsForFilter = (cards: FleetTaskView[]): FleetTaskView[] =>
    filter.projectId === ALL_PROJECTS
      ? cards
      : cards.filter((card) => matchesProjectFilter(card, filter))

  /** 当前筛选下真正画出来的卡（跨 lane 拍平）——失败聚合与 usage 均值的分母就是这一份。 */
  const visibleLaneCards = (board: ReturnType<typeof projectBoard>): FleetTaskView[] => {
    const visible: FleetTaskView[] = []
    for (const lane of board.lanes) {visible.push(...laneCardsForFilter(lane.cards))}
    return visible
  }

  const buildBoardArea = (
    tasks: FleetTaskView[],
    board: ReturnType<typeof projectBoard>,
    tree: ReturnType<typeof projectTree>
  ): HTMLElement => {
    // F-106：依赖徽标/抽屉依赖区的上游状态索引（全量 tasks，不受 lane 过滤与搜索影响）。
    statusIndex = statusIndexById(tasks)
    const wrap = withTestId(el('div', 'board-wrap'), 'board-wrap')
    const filtered =
      filter.lanes.length > 0 || filter.query.trim() !== '' || filter.projectId !== ALL_PROJECTS
    // 空态也保留五条 lane（用户要看到流程全貌），只在顶部给一条引导横幅。
    // F-755 §1.1：横幅只在 ready 档画——首帧那份 EMPTY_SNAPSHOT 是占位，不是「库里真没任务」。
    if (tasks.length === 0 && frame.isEmptyLibrary()) {wrap.appendChild(buildEmptyBanner())}
    if (view === 'tree') {
      wrap.appendChild(treeAreaFor(tree))
      appendSelectedDrawer(wrap, tasks)
      return wrap
    }
    const boardEl = withTestId(el('div', 'board'), 'board')
    for (const lane of board.lanes) {
      // 项目筛选在泳道侧同样收口（counts 用全量、这里只影响可见卡）：projectBoard 的
      // 泳道分组与名额口径一字未动，收口发生在渲染层（与洞察格共用 laneCardsForFilter）。
      const cards = laneCardsForFilter(lane.cards)
      const laneEl = el('section', 'lane')
      laneEl.setAttribute('data-lane', lane.id)
      withTestId(laneEl, `lane-${lane.id}`)
      const head = el('div', 'lane-head')
      const title = el('span', 'lane-title')
      title.textContent = lane.title
      const count = withTestId(el('span', 'lane-count tabular'), `lane-count-${lane.id}`)
      count.textContent = frame.countText(String(cards.length))
      head.append(title, count)
      const body = withTestId(el('div', 'lane-body'), `lane-body-${lane.id}`)
      if (cards.length === 0) {
        const hint = el('div', 'lane-hint')
        hint.textContent = filtered ? '没有匹配的任务' : (LANE_EMPTY_HINTS[lane.id] ?? '')
        body.appendChild(hint)
      }
      for (const card of cards) {body.appendChild(buildCard(card))}
      laneEl.append(head)
      // D8：项目名额被待评审占满时，排队区必须说清「被谁挡住、挡了多久」，而不是只报数字。
      if (lane.id === 'queued' && board.starvation !== '') {
        const sub = withTestId(el('div', 'lane-sub'), 'starvation')
        sub.textContent = board.starvation
        sub.setAttribute('title', board.starvation)
        laneEl.appendChild(sub)
      }
      laneEl.append(body)
      boardEl.appendChild(laneEl)
    }
    wrap.appendChild(boardEl)
    appendSelectedDrawer(wrap, tasks)
    return wrap
  }

  // ── 交互 ──

  const toggleLane = (laneId: string): void => {
    filter.lanes = filter.lanes.includes(laneId)
      ? filter.lanes.filter((id) => id !== laneId)
      : [...filter.lanes, laneId]
    render()
  }

  /** 视图切换只换呈现视角，filter（lanes / query / projectId）一字不动地跟过去。 */
  const setView = (next: 'lanes' | 'tree'): void => {
    if (view === next) {return}
    view = next
    render()
  }

  /** 项目筛选（单选，再点一次回到「全部项目」）。泳道侧同样生效，两视图口径一致。 */
  const selectProject = (projectId: string): void => {
    filter.projectId = filter.projectId === projectId ? ALL_PROJECTS : projectId
    render()
  }

  /** 洞察带开关（F-708）：与 toggleCollapse 同形状——改闭包 → 全量重绘，不碰任何计数与筛选。 */
  const toggleInsights = (): void => {
    insightsOpen = !insightsOpen
    render()
  }

  /** 折叠：纯呈现，计数一律不动（把项目折起来 ≠ 把项目筛掉）。 */
  const toggleCollapse = (kind: 'project' | 'task', id: string): void => {
    const bucket = kind === 'project' ? collapsed.projects : collapsed.tasks
    const next = bucket.includes(id) ? bucket.filter((entry) => entry !== id) : [...bucket, id]
    collapsed =
      kind === 'project' ? { ...collapsed, projects: next } : { ...collapsed, tasks: next }
    render()
  }

  /** Q4：done 上不上图。只换树画出来的节点，tree-summary 的计数一字不变。 */
  const toggleShowDone = (): void => {
    showDone = !showDone
    render()
  }

  /**
   * 打开抽屉即算「看过」：对 unseen 任务 fire-and-forget 上报 markSeen，失败静默（catch 空处理，
   * 不弹错误不打断抽屉）。清标记不在这里做——等 worker 推新快照整体重绘，不本地猜状态改 unseen。
   */
  const requestMarkSeen = (taskId: string): void => {
    const tasks = Array.isArray(snapshot?.tasks) ? snapshot.tasks : []
    const openedTask = tasks.find((task) => task?.id === taskId)
    if (openedTask?.unseen !== true) {return}
    void orcaApi.plugin.request(REQUESTS.action, { action: 'markSeen', taskId }).catch(() => {
      // worker 未起 / 请求失败都静默：markSeen 只是提示性上报。
    })
  }

  /**
   * 拉一页 diff（fleet.diff，F-401/F-402）。seq 防竞态：翻页/换任务后的过期响应直接丢弃；
   * worker 返回 {error} 与请求 reject 都落在 diff 区行内提示，不打崩看板。
   */
  const fetchDiffPage = async (taskId: string, page: number): Promise<void> => {
    const seq = ++diffSeq
    diffView = { phase: 'loading' }
    render()
    try {
      // 契约见 shared/fleet-protocol.mjs：{taskId, page?} → {pages, page, lines, patch?, error?}。
      const res = (await orcaApi.plugin.request(REQUESTS.diff, { taskId, page })) as {
        pages?: unknown
        page?: unknown
        lines?: unknown
        patch?: unknown
        error?: unknown
      } | null
      if (disposed || selectedId !== taskId || seq !== diffSeq) {return}
      if (
        res !== null &&
        typeof res === 'object' &&
        typeof res.error === 'string' &&
        res.error !== ''
      ) {
        diffView = { phase: 'error', message: res.error }
      } else if (
        res !== null &&
        typeof res === 'object' &&
        typeof res.pages === 'number' &&
        Number.isFinite(res.pages) &&
        typeof res.page === 'number' &&
        Number.isFinite(res.page) &&
        typeof res.patch === 'string'
      ) {
        diffView = {
          phase: 'ready',
          pages: res.pages,
          page: res.page,
          lines: typeof res.lines === 'number' ? res.lines : 0,
          patch: res.patch
        }
      } else {
        diffView = { phase: 'error', message: 'diff 响应格式异常' }
      }
    } catch (error) {
      if (disposed || selectedId !== taskId || seq !== diffSeq) {return}
      diffView = { phase: 'error', message: error instanceof Error ? error.message : String(error) }
    }
    render()
  }

  /** 拉 why 决策链（fleet.why，F-602）：抽屉打开即拉一次；失败落在 why 区行内提示。 */
  const fetchWhy = async (taskId: string): Promise<void> => {
    const seq = ++whySeq
    whyView = { phase: 'loading' }
    render()
    try {
      // 契约见 shared/fleet-protocol.mjs：{taskId} → {taskId, chain: WhyChainEntry[]}（新→旧 ≤100 条）。
      const res = (await orcaApi.plugin.request(REQUESTS.why, { taskId })) as {
        chain?: unknown
      } | null
      if (disposed || selectedId !== taskId || seq !== whySeq) {return}
      const chain =
        res !== null && typeof res === 'object' && Array.isArray(res.chain)
          ? (res.chain as { at?: unknown; kind?: unknown; source?: unknown; text?: unknown }[])
          : null
      whyView =
        chain === null ? { phase: 'error', message: 'why 响应格式异常' } : { phase: 'ready', chain }
    } catch (error) {
      if (disposed || selectedId !== taskId || seq !== whySeq) {return}
      whyView = { phase: 'error', message: error instanceof Error ? error.message : String(error) }
    }
    render()
  }

  /**
   * 拉某一轮的决策链（fleet.why { taskId, runId }，F-707）：**只有点了那颗钮才发**——
   * 抽屉打开时不预取、不轮询、也不在 snapshot 里。失败落在这轮的链区行内提示。
   */
  const fetchRunChain = async (taskId: string, runId: string): Promise<void> => {
    const seq = ++runChainSeq
    runChain = { runId, view: { phase: 'loading' } }
    render()
    try {
      const res = (await orcaApi.plugin.request(REQUESTS.why, { taskId, runId })) as {
        chain?: unknown
      } | null
      if (disposed || selectedId !== taskId || seq !== runChainSeq) {return}
      const chain =
        res !== null && typeof res === 'object' && Array.isArray(res.chain)
          ? (res.chain as { at?: unknown; kind?: unknown; source?: unknown; text?: unknown }[])
          : null
      runChain = {
        runId,
        view:
          chain === null
            ? { phase: 'error', message: 'why 响应格式异常' }
            : { phase: 'ready', chain }
      }
    } catch (error) {
      if (disposed || selectedId !== taskId || seq !== runChainSeq) {return}
      runChain = {
        runId,
        view: { phase: 'error', message: error instanceof Error ? error.message : String(error) }
      }
    }
    render()
  }

  /** 同一颗钮再点收起；换一轮即重发一次请求（任何时刻最多一条 run 级链在飞）。 */
  const toggleRunChain = (taskId: string, runId: string): void => {
    if (runChain?.runId === runId) {
      runChainSeq += 1
      runChain = null
      render()
      return
    }
    void fetchRunChain(taskId, runId)
  }

  /**
   * 拉回收提示（F-405）：走 fleet.command 的 fleet.cleanup 单任务路径（worker 侧同源复用
   * worker/surface/cleanup.mjs：store 行缺 worktreePath 时用 workspace.list 兜底补绝对路径）。
   * 仅终态任务调用；失败落回收区行内提示——回收是伴生信息，绝不能崩掉抽屉。
   */
  const fetchCleanupHint = async (taskId: string): Promise<void> => {
    const seq = ++cleanupSeq
    cleanupView = { phase: 'loading' }
    render()
    try {
      const res = (await orcaApi.plugin.request(REQUESTS.command, {
        command: 'fleet.cleanup',
        args: { taskId }
      })) as { message?: unknown; path?: unknown } | null
      if (disposed || selectedId !== taskId || seq !== cleanupSeq) {return}
      cleanupView =
        res !== null && typeof res === 'object' && typeof res.message === 'string'
          ? {
              phase: 'ready',
              message: res.message,
              path: typeof res.path === 'string' && res.path !== '' ? res.path : null
            }
          : { phase: 'error', message: 'cleanup 响应格式异常' }
    } catch (error) {
      if (disposed || selectedId !== taskId || seq !== cleanupSeq) {return}
      cleanupView = {
        phase: 'error',
        message: error instanceof Error ? error.message : String(error)
      }
    }
    render()
  }

  const openDrawer = (taskId: string): void => {
    selectedId = taskId
    actionError = null
    injectText = ''
    cardErrorTaskId = null
    cardError = null
    // 换任务/打开抽屉即复位取消武装态，防止确认态从一个任务/作用域带到另一个。
    armedCancel = null
    diffView = null
    whyView = null
    // F-707：换任务即收起已展开的轮次，并作废在飞的 run 级响应（重开同一个任务也不能留下上一轮的链）。
    runChain = null
    runChainSeq += 1
    cleanupView = null
    requestMarkSeen(taskId)
    // F-402/F-602：抽屉打开时异步拉 diff 第 1 页（有改动统计才拉）与 why 决策链；
    // 完成后各自 render，打开瞬间先看到 loading 占位。
    const tasks = Array.isArray(snapshot?.tasks) ? snapshot.tasks : []
    const opened = tasks.find((task) => task?.id === taskId) ?? null
    if (opened?.review?.diffStat) {void fetchDiffPage(taskId, 1)}
    void fetchWhy(taskId)
    // F-405：终态任务多拉一条回收提示（done/failed 才有 worktree 可回收，见口径注释）。
    if (opened !== null && BOARD_RECYCLABLE_STATUSES.has(String(opened.status))) {
      void fetchCleanupHint(taskId)
    }
    render()
  }

  const closeDrawer = (): void => {
    selectedId = null
    actionError = null
    injectText = ''
    armedCancel = null
    diffView = null
    whyView = null
    runChain = null
    runChainSeq += 1
    cleanupView = null
    render()
  }

  /**
   * 对具体任务发起 fleet.action（卡片/抽屉共用）：成功后清输入并重绘（worker 也会推新快照）；
   * 失败行内提示——抽屉开着且就是当前任务时落在抽屉里，否则挂在任务卡上，不打崩看板。
   */
  const runActionOn = async (
    taskId: string,
    action: string,
    payload?: { text?: string }
  ): Promise<void> => {
    actionError = null
    // 真正发action即消费掉取消确认态：绝不把上一次的武装留到后续请求。
    armedCancel = null
    if (cardErrorTaskId === taskId) {
      cardErrorTaskId = null
      cardError = null
    }
    render()
    try {
      // 契约见 shared/fleet-protocol.mjs：{ action, taskId, payload? }。
      const input = payload ? { action, taskId, payload } : { action, taskId }
      await orcaApi.plugin.request(REQUESTS.action, input)
      if (disposed) {return}
      // 注入/答复文本已送达：清空输入（「续跑」不会再误带旧答复）。
      if (action === 'inject' || action === 'answer') {injectText = ''}
      render()
    } catch (error) {
      if (disposed) {return}
      const message = error instanceof Error ? error.message : String(error)
      if (selectedId === taskId) {
        actionError = message
      } else {
        cardErrorTaskId = taskId
        cardError = message
      }
      render()
    }
  }

  /** 抽屉动作入口（老签名保持：以当前选中任务为准）。 */
  const runAction = (action: string, payload?: { text?: string }): Promise<void> =>
    selectedId === null ? Promise.resolve() : runActionOn(selectedId, action, payload)

  /** 该任务在指定作用域（卡片/抽屉）上是否已武装取消确认。 */
  const isCancelArmed = (taskId: string, scope: CancelScope): boolean =>
    armedCancel !== null && armedCancel.taskId === taskId && armedCancel.scope === scope

  /**
   * 两步取消：首点只把按钮武装成「确认取消」并重绘（不发请求），再点同一按钮才真正发
   * fleet.action cancel（不带文本 payload）。武装态由快照/换任务/其它动作复位，防误触。
   */
  const activateCancel = (taskId: string, scope: CancelScope): void => {
    if (isCancelArmed(taskId, scope)) {
      armedCancel = null
      void runActionOn(taskId, 'cancel')
      return
    }
    armedCancel = { taskId, scope }
    render()
  }

  // ── 全量重绘 ──

  const render = (): void => {
    const tasks = snapshot?.tasks ?? EMPTY_SNAPSHOT.tasks
    const board = projectBoard(snapshot ?? EMPTY_SNAPSHOT, filter)
    // F-702：树视图与泳道视图吃同一份 filter、同一份 snapshot（不新增任何请求面）。
    const tree = projectTree(snapshot ?? EMPTY_SNAPSHOT, filter)

    // 焦点保持：重绘会重建 input，把焦点/光标还给同 testid 节点（搜索框连续打字用）。
    const active = root.ownerDocument.activeElement
    const activeId =
      active instanceof HTMLElement && root.contains(active)
        ? active.getAttribute('data-testid')
        : null
    const caret =
      active instanceof HTMLInputElement && active.selectionStart !== null
        ? active.selectionStart
        : null

    const scroll = guard.captureScroll(root)

    while (root.firstChild) {root.removeChild(root.firstChild)}
    root.appendChild(styleEl)
    // F-755 §1.1：连接中 / 快照拉取失败提示条排在工具栏之上（ready 且无失败时是空片段，等于不画）。
    root.appendChild(buildFrameNotice(frame, root.ownerDocument))
    root.appendChild(buildToolbar(board, tree))
    // F-705/F-706：洞察条夹在工具栏与板面之间——两个视图（泳道 / 项目树）共用同一份，
    // 它只读 snapshot + 投影，不参与 lane 分组与名额计算。F-708：默认折成一行摘要。
    root.appendChild(
      renderInsightBand(
        { board, snapshot, insightsOpen },
        {
          openDrawer,
          openNewTaskModal,
          toggleInsights,
          occupancyTitle,
          visibleLaneCards,
          failureInsight,
          usageInsight,
          agentKindEvidence,
          unknownAgentKinds,
          pillClass,
          kindTierPillClass,
          EMPTY_SNAPSHOT
        }
      )
    )
    root.appendChild(buildBoardArea(tasks, board, tree))
    // 新建任务弹层：盖在面板之上（开着时快照推送重绘仍保留已填内容，值取自 modalForm）。
    if (modalOpen)
      {root.appendChild(
        buildNewTaskModal(
          {
            snapshot,
            modalForm,
            splitPlan,
            splitIndex,
            modalError,
            creating,
            modalNote,
            AGENT_KIND_OPTIONS
          },
          {
            closeNewTaskModal,
            splitRelationText,
            gotoSplitItem,
            submitNewTask,
            render
          }
        )
      )}
    // E1 凭据弹层：与新建任务弹层互斥，同样靠闭包重绘保住正在粘贴的输入。
    if (tokenModalOpen)
      {root.appendChild(
        buildTokenModal(
          {
            tokenStatus,
            tokenStatusNote,
            tokenDraft,
            tokenSubmitting,
            tokenReceipt,
            tokenError,
            tokenClearing,
            tokenClearResult,
            tokenClearError
          },
          {
            closeTokenModal,
            submitGithubToken,
            clearGithubToken,
            fetchTokenStatus,
            setTokenDraft: (value) => {
              tokenDraft = value
            }
          }
        )
      )}
    // F-712 智能派发轻弹层：与另两层互斥（开任一层都会关掉它），等待态靠闭包重绘保住已打的话。
    if (dispatchOpen)
      {root.appendChild(
        buildDispatchModal(
          { dispatchText, dispatchThinking, dispatchNote },
          {
            closeDispatchModal,
            submitDispatch,
            setDispatchText: (value) => {
              dispatchText = value
            }
          }
        )
      )}

    if (activeId !== null) {
      const restored = root.querySelector(`[data-testid="${activeId}"]`)
      if (restored instanceof HTMLElement) {
        restored.focus()
        if (caret !== null && restored instanceof HTMLInputElement) {
          try {
            restored.setSelectionRange(caret, caret)
          } catch {
            // 个别 input 类型不支持选区；忽略。
          }
        }
      }
    }
    // F-755 §1.3：滚动还原排在焦点之后（focus() 会把容器带到顶部），两者互不覆盖。
    guard.restoreScroll(root, scroll)
  }

  // ── 数据流接线 ──

  // ── PRD 4.2 首屏计时：两个落点各自只报一次，互不覆盖 ──
  // 下一帧取值（宿主没有 rAF 才退回 setTimeout 0），此时这次 render 已经提交；
  // 取值/写 window/打日志任何一步失败都吞掉，绝不影响渲染。
  // breakdown 在同一帧回调里、同一个 sampledAt 上求值：归因读数因此天然继承 disposed/后台丢弃
  // 两道闸——被后台污染的窗口里，一个数都不外发（宁可没数，不要假数）。
  const emitMetric = (reading: BoardMetricReading): void => {
    if (typeof window !== 'undefined') {(window as BoardMetricsWindow)[reading.key] = reading.ms}
    console.info(`[fleet-board] ${reading.name}=${reading.ms}`)
    // D13：经受支持的请求通道上报一次（worker 校验后写审计）；fire-and-forget，失败一律吞掉。
    // 超过 worker 上限的读数原样发出去，由它落 board.metric.rejected——这里绝不夹到线内。
    void orcaApi.plugin
      .request(REQUESTS.reportMetric, { name: reading.name, ms: reading.ms })
      .catch(() => {})
  }

  const reportMetricOnNextFrame = (
    name: BoardMetricName,
    key: BoardMetricWindowKey,
    breakdown: (sampledAt: number) => BoardMetricReading[] = () => []
  ): void => {
    const report = (): void => {
      try {
        if (disposed || mountedAt === null) {return}
        // D30：计时窗口内文档不可见（后台挂载/被切走）→ 这数含的是后台时长。丢弃：不写 window、
        // 不走 reportMetric（否则下游把这 46.7 秒当真数入账），只留一条可 grep 的丢弃痕迹。
        if (
          sawHiddenDuringMeasurement ||
          (visibilityTrackable && ownerDocument.visibilityState === 'hidden')
        ) {
          console.info(`[fleet-board] ${name}=discarded:document-hidden-during-measurement`)
          return
        }
        const sampledAt = performance.now()
        emitMetric({ name, key, ms: Math.max(0, Math.round(sampledAt - mountedAt)) })
        for (const reading of breakdown(sampledAt)) {emitMetric(reading)}
      } catch {
        // 取数/上报失败不影响看板。
      }
    }
    try {
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(report)
      } else {
        setTimeout(report, 0)
      }
    } catch {
      // 调度不可用：放弃这半边的计时，渲染照常。
    }
  }

  let firstFrameReported = false
  /** first-frame-ms 维持既有口径：mount → 空态首帧提交（只此一处触发，后续重绘不覆盖）。 */
  const reportFirstFrameOnce = (): void => {
    if (firstFrameReported) {return}
    firstFrameReported = true
    reportMetricOnNextFrame('first-frame-ms', '__fleetBoardFirstFrameMs')
  }

  let firstDataFrameReported = false
  /**
   * first-data-frame-ms：mount → 第一份真正含数据的快照完成 render 后的下一帧。
   * 「含数据」= tasks 或 projects 任一非空。为什么这样判：PRD 4.2 验收的是带数据的首屏，
   * 两者都空的快照与挂载占位 EMPTY_SNAPSHOT 同形（只画「还没有任务」空态），量它等于又量
   * 一次空态；projects 也算数据——它驱动名额计量与新建任务的项目列表，是 worker 已交回真实
   * 看板内容的证据。两者都空就继续等下一份快照，这个数保持不报。
   */
  const snapshotHasData = (value: FleetSnapshot | null): boolean => {
    if (value === null) {return false}
    const tasks = Array.isArray(value.tasks) ? value.tasks : []
    const projects = Array.isArray(value.projects) ? value.projects : []
    return tasks.length > 0 || projects.length > 0
  }
  // D75 归因读数②的时刻锚点：applySnapshot 里的 render() 是同步全量重建，走到这里这次提交
  // 已经完成。它与帧回调落地时刻相减，就是「数据已在手、只等一帧」那一段。
  let firstDataCommittedAt: number | null = null
  const reportFirstDataFrameOnce = (): void => {
    if (firstDataFrameReported) {return}
    firstDataFrameReported = true
    firstDataCommittedAt = readNow()
    reportMetricOnNextFrame('first-data-frame-ms', '__fleetBoardFirstDataFrameMs', (sampledAt) => {
      const readings: BoardMetricReading[] = []
      if (snapshotRoundTripMs !== null) {
        readings.push({
          name: 'snapshot-rpc-ms',
          key: '__fleetBoardSnapshotRpcMs',
          ms: snapshotRoundTripMs
        })
      }
      if (firstDataCommittedAt !== null) {
        readings.push({
          name: 'data-to-frame-ms',
          key: '__fleetBoardDataToFrameMs',
          ms: Math.max(0, Math.round(sampledAt - firstDataCommittedAt))
        })
      }
      return readings
    })
  }

  // worker 全量推送：未裁剪的帧整体替换，裁过的帧只触发重拉（见 applyPushFrame）。
  const disposePush = orcaApi.plugin.on(EVENTS.state as PluginEventName, applyPushFrame)
  // 域事件即时刷新：防抖 500ms 重拉 snapshot（避免事件风暴打爆桥）。
  const disposeAgent = orcaApi.on('agent.status.changed' as FrameEventName, scheduleRefresh)

  // F-508 编辑器字体对齐：has 是同步 feature 探测（方法 since host API 1.6；旧宿主、甚至 frame
  // 没有 host 成员都得照常跑），探测不过就整个跳过、留在样式表兜底。frame 的 on 会代调
  // events.subscribe（见 orca/index.d.ts 注释），事件本身不需要 capability。
  let disposeTypography: Unsubscribe | null = null
  if (typeof orcaApi.host?.has === 'function' && orcaApi.host.has('editor.readTypography')) {
    void orcaApi.host
      .call('editor.readTypography')
      .then((typography) => {
        if (!disposed) {applyTypography(root, typography as EditorTypographyLike)}
      })
      .catch(() => {
        // 宿主侧拒绝（unknown_method/超时）：兜底外观不变，不打扰看板。
      })
    try {
      disposeTypography = orcaApi.on(
        'editor.typography.changed' as FrameEventName,
        (typography) => {
          if (!disposed) {applyTypography(root, typography as EditorTypographyLike)}
        }
      )
    } catch {
      // on 抛错（frame 实现缺该事件）：退化成只读一次。
      disposeTypography = null
    }
  }

  // Escape：先关弹层再关抽屉（弹层优先），挂 document 上，焦点在输入框里也生效。
  const onKeydown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') {return}
    if (dispatchOpen) {
      closeDispatchModal()
      return
    }
    if (tokenModalOpen) {
      closeTokenModal()
      return
    }
    if (modalOpen) {
      closeNewTaskModal()
      return
    }
    if (selectedId !== null) {closeDrawer()}
  }
  root.ownerDocument.addEventListener('keydown', onKeydown)

  // 首帧：先空态渲染，snapshot 异步到位后整体替换。
  render()
  // PRD 4.2：空态首帧提交后回报一次（带数据首帧在 applySnapshot 里另行报）。
  reportFirstFrameOnce()
  void refresh()
  // E1：挂载即读一次 token 状态，工具栏的三态 pill 首屏就有（读失败留 unknown，不猜「未配置」）。
  void fetchTokenStatus()
  // ack 文档：plugin shot 等 editorSubscribed 5s，等不到就报 "never asked for its document"
  //（orca.document.get() 会 markDocumentSubscribed，见 plugin-panel-shell-document.ts:31-34）。
  void orcaApi.document?.get?.().catch(() => {})

  return function disposeBoard(): void {
    disposed = true
    // E1 凭据卫生：卸载即丢掉未提交的草稿，闭包里不留第二份（root.remove() 只摘 DOM）。
    tokenDraft = ''
    tokenModalOpen = false
    unsubscribe(disposePush)
    unsubscribe(disposeAgent)
    if (disposeTypography !== null) {unsubscribe(disposeTypography)}
    if (visibilityTrackable)
      {ownerDocument.removeEventListener('visibilitychange', onVisibilityChange)}
    root.ownerDocument.removeEventListener('keydown', onKeydown)
    if (treeCanvas !== null) {
      treeCanvas.dispose()
      treeCanvas = null
      treeCanvasHost = null
    }
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer)
      debounceTimer = null
    }
    retry.dispose()
    root.remove()
  }
}

// ── 真机入口：宿主页只有 <div id="root"></div> + module script、没有任何挂载逻辑
//（plugin-frame-source-serving.ts:25-28）——模块加载即自挂载。测试环境（happy-dom）没有
// #root，不会触发这里，测试直接调 mountBoard(container, fake)。
const bootRoot = typeof document === 'undefined' ? null : document.getElementById('root')
if (bootRoot !== null) {
  mountBoard(bootRoot)
}
