/**
 * editor ↔ worker 契约的类型面，镜像 shared/fleet-protocol.mjs 的三个 request 与一个 event。
 * 常量本体（REQUESTS/EVENTS）在 shared/fleet-protocol.mjs，board.tsx 直接 import 它；
 * 这里只做 `declare module 'orca'` 的声明合并（PluginRequests / PluginPanelEvents），
 * 写法参照 examples/plugins/hello-worker-panel/src/protocol.ts。
 * TaskView / FleetSnapshot 的完整字段说明见 shared/fleet-protocol.mjs 的 @typedef。
 *
 * 注意：本文件没有顶层 export，所以下面的 Fleet* interface 是全局环境类型，
 * editor/*.tsx 与 editor/*.test.tsx 直接使用（无需 import）。
 */

/**
 * 单条任务事件（TaskView.events 的元素，新→旧；镜像 shared/fleet-protocol.mjs TaskEventView）。
 */
type FleetTaskEventView = {
  kind: string
  text: string
  at: string
  /**
   * 这一条事件属于哪一轮派发（F-707 按轮次展开决策链）。observer 只投影 store 行的驼峰 `runId` 列
   * （`worker/observer/observer.mjs` 的 `eventRunId`；库列名是 `run_id`，两套 store 的 listEvents 出口
   * 都改成了名 runId），三态与 parentTaskId 同一套口径：
   * - 非空字符串 → 属于这一轮；
   * - `null` → 列在、但确认这一条不属于任何一轮；
   * - **字段整体缺省** → 这一列无从得知（老替身快照；sqlite 出口永远带该列，生产不会缺省）。
   * 板面把「缺省」与「null」当成两件事：前者说「无法按轮次分组」，后者只是这一条没有轮次。
   */
  runId?: string | null
  /**
   * 这一条派发留下的**会话锚点**（S5b 补 F-707 剩下那一半：续跑读的就是它）。observer 只从
   * `kind === 'launched'` 的 payload.sessionId 投影（`worker/observer/observer.mjs` 的 `eventSessionId`），
   * 三态与 runId 同一套口径：
   * - 非空字符串 → 这一条有可用锚点（值来自 launched payload，**且已过 D84 闸门**）；
   * - `null` → 列在、但确认这一条没有可用锚点。它有两种原因，**S5d 起由下面那一列 `sessionLost` 分开**
   *   （`true` = 被 D84 判失效，续跑没接上原会话；`false` 或那一列缺省 = 本来就没有——无头首轮天生拿不到，
   *   生产 346 条 launched 里 151 条如此）：证据就在同一条 launched 的 payload 上，不必去 audit 里找；
   * - **字段整体缺省** → 无从得知：这一行不是 launched，或它的 payload 里根本没有 sessionId 这个键
   *   （老替身 / 裸行）。缺省不等于 null——前者是「这一列没说法」，后者是「确认没有锚点」。
   * 板面只把它当展示证据，不新增任何按会话的操作（会话层仍是 task.paneKey + 既有「聚焦终端」）。
   */
  sessionId?: string | null
  /**
   * 这一条 launched 是否被 **D84 判为续跑没接上原会话**（S5d）。observer 只从 `kind === 'launched'` 的
   * payload.sessionLost 投影（`worker/observer/observer.mjs` 的 `eventSessionLost`，判据逐字抄调度器），
   * 三态与 sessionId / runId 同一套口径：
   * - `true` → 这一条被 D84 判失效，它的 `sessionId` 必为 null；
   * - `false` → payload 带这个键且确认没失效（含脏值 `'true'` / `1`：只有严格 `=== true` 算失效）；
   * - **字段整体缺省** → 无从得知：这一行不是 launched，或它的 payload 里没有 sessionLost 这个键。
   *   缺省**不写成 false**——别的 kind 的行从没参与过 D84 判定，给个 false 等于宣称「查过，没失效」。
   */
  sessionLost?: boolean
}

/** why 决策链单条（fleet.why 的 chain 元素，新→旧；镜像 shared/fleet-protocol.mjs WhyChainEntry）。 */
type FleetWhyChainEntry = {
  /** ISO 时间。 */
  at: string
  /** 机器 kind（时间线事件 kind / intervention kind / audit kind）。 */
  kind: string
  /** 来源：event = 任务时间线，intervention = 人工干预记录，audit = store 审计。 */
  source: 'event' | 'audit' | 'intervention'
  /** 人读摘要。 */
  text: string
}

/** 看板单张卡片 / 一条任务的完整视图（shared/fleet-protocol.mjs TaskView）。 */
type FleetTaskView = {
  id: string
  title: string
  status: 'pending_approval' | 'queued' | 'running' | 'wait_review' | 'done' | 'failed' | 'paused'
  lane: 'needs_you' | 'running' | 'review' | 'queued' | 'done'
  projectId: string
  agentKind: string
  base: string | null
  branch: string | null
  worktreeName: string | null
  startedAt: string | null
  updatedAt: string
  elapsedMs: number
  timeoutSec: number | null
  usage: { turns: number | null; tokens: number | null }
  needsYou: { kind: 'approve' | 'paused' | 'timeout'; question: string | null } | null
  review: { diffStat: string | null; prUrl: string | null } | null
  /** 终端 pane id（最近 'launched' 的 paneKey，聚焦终端用）；worker 未实现时缺省。 */
  paneKey?: string | null
  lastEvent: string | null
  unseen: boolean
  /** 最近事件（新→旧，≤20 条）；worker 未实现时缺省，编辑器须容忍无此字段。 */
  events?: FleetTaskEventView[]
  /**
   * 拆单依赖（F-106）：上游任务 id 列表，全部 done 才允许被调度认领。
   * observer 已按 store 行的 depends_on 列投影（`worker/observer/observer.mjs` 的 `taskDependsOn`），
   * 字段在就只认字段（空数组 = 没有依赖，不再回退）；仅当字段缺省（老库 / 替身快照）时，看板才回退到
   * 从 kind='dependency' 事件的 text 抠 id（board-projection.dependencyIdsOf）。仍声明成可选。
   */
  dependsOn?: string[]
  /**
   * 父任务展示 id（血缘，不参与门控）；observer 已按 store 行的 parent_task_id 列投影
   * （`worker/observer/observer.mjs` 的 `taskParentTaskId`）：有列无父 → null，
   * 仅当行上根本没有该列（老库 / 替身快照）时字段整体缺省，看板按「无从得知」处理。
   */
  parentTaskId?: string | null
}

/** D8 项目级队列饥饿一条（FleetSnapshot.starvation 的元素；镜像 scheduler 的 computeStarvation）。 */
type FleetStarvation = {
  projectId: string
  projectName: string
  projectLimit: number
  blockedCount: number
  oldestQueuedAt: string | null
  holders: Array<{ taskId: string; status: string; title: string; ageSec: number }>
}

/** F-724 第 1 轮快照字段 hostSessions 的单行（shared/fleet-protocol.mjs FleetSnapshot.hostSessions）。 */
type FleetHostSessionItem = {
  sessionId: string
  agent: string | null
  title: string | null
  branch: string | null
  /** ISO 时间；宿主没给有效时刻时是 null。 */
  updatedAt: string | null
}

/**
 * F-724：本机宿主里 running 且舰队没有 launched sessionId 锚点对应的会话（只读，≤20 条）。
 * 三态同 eventDup / hostIssue：**存在** = 读到了（`items: []` 是「确实没有」）、
 * **整体缺省** = 没读到（无能力 / 读失败 / 还没轮询过），缺省不等于 0。
 * 通道只列本机 local 宿主（SSH / WSL / paired 宿主的会话永远不在其中），面板不许暗示「全机」。
 */
type FleetHostSessions = {
  items: FleetHostSessionItem[]
  truncated: boolean
}

/** 全量快照（shared/fleet-protocol.mjs FleetSnapshot）。 */
type FleetSnapshot = {
  revision: number
  tasks: FleetTaskView[]
  /** D66 双口径：active = 占槽数（running + wait_review，与 limit 同口径可直接比），activeIncludingQueued = 含 queued 的活跃总数。 */
  projects: Array<{
    id: string
    name: string
    active: number
    limit: number
    activeIncludingQueued?: number
  }>
  /** 调度器全局并发上限；编辑器名额取 min(globalCap, Σ项目 limit)，缺省退回 Σ项目 limit。 */
  globalCap?: number
  /** 项目级队列饥饿（D8）：名额被占满且仍有 queued 等待时出现；无饥饿时整体缺省，编辑器须容忍无此字段。 */
  starvation?: FleetStarvation[]
  /** F-724 未纳管宿主会话（缺省 = 没读到，编辑器不加脚注那一段、也不出带）。 */
  hostSessions?: FleetHostSessions
  /**
   * 只出现在推送帧（`EVENTS.state`）：worker 为塞进 256KiB 裁过这一帧，`tasks` 因此是**局部视图**
   * （非活动任务先被丢，极端时只剩空数组）。拿它整体替换就是板面跳闪的来源，所以带标记的帧只当
   * 重拉信号。拉取路径不过裁剪、永不带此字段；与 `hostSessions.truncated` 无关，别混着读。
   */
  truncated?: boolean
}

declare module 'orca' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging needs an interface
  interface PluginRequests {
    /** input {} → 全量快照。 */
    'fleet.snapshot': { input: Record<string, never>; output: FleetSnapshot }
    /**
     * 人工动作。approve/reject 带 { note? }；inject/answer 带 { text }；focus/markSeen/salvage 等其余无 payload。
     * focus 是视图动作：terminal.focus 聚焦任务终端（F-503），不改状态，仅 pending_approval 前报错。
     * cancel 是人工终止：终态 failed（reason 'cancelled_by_user'），done/failed 拒绝。
     * salvage（D46）把该任务工作树里的未提交改动 add+commit 到它自己的分支：仅 failed/wait_review
     * 开放，不 push / 不删树 / 不改状态，干净则不产生提交；成功时 output 带 salvage 明细（见 shared 契约）。
     */
    'fleet.action': {
      input: {
        action:
          | 'approve'
          | 'reject'
          | 'inject'
          | 'answer'
          | 'pause'
          | 'resume'
          | 'cancel'
          | 'focus'
          | 'markSeen'
          | 'salvage'
        taskId: string
        payload?: { note?: string; text?: string }
      }
      output: {
        ok: true
        salvage?: {
          committed: boolean
          reason?: 'nothing_to_salvage'
          message?: string
          commit?: string | null
          dirtyFiles?: number
          files?: string[]
          branch?: string | null
          subject?: string | null
        }
      }
    }
    /** 新建任务（M2 开放；工具栏按钮在此之前禁用）。 */
    'fleet.createTask': {
      input: {
        title: string
        prompt: string
        projectId?: string
        agentKind?: string
        base?: string
        timeoutSec?: number
        maxTurns?: number
        budgetUsd?: number
        idempotencyKey?: string
        /** 新建任务（F-101）：brief 文件路径（workspace 根相对或绝对，≤64KiB），worker 读正文并进 prompt。 */
        briefPath?: string
        /** 拆单（F-106）：上游任务 id 列表，全部 done 才认领；自引用/环 worker 侧直接拒绝。 */
        dependsOn?: string[]
        /** 拆单（F-106）：父任务展示 id（血缘，不参与门控）。 */
        parentTaskId?: string
      }
      /** deduped（F-103）：命中已有幂等键、返回的是已有任务，没有新建。 */
      output: { taskId: string; deduped?: boolean }
    }
    /**
     * diff 分页查看（F-401/F-402）：page 从 1 起、缺省 1，越界由 worker 夹回有效范围。
     * 成功 patch 为该页文本（每页 ≤64KiB，整条响应 ≤256KiB）；失败带 error 文案不带 patch。
     */
    'fleet.diff': {
      input: { taskId: string; page?: number }
      output: { pages: number; page: number; lines: number; patch?: string; error?: string }
    }
    /** why 溯源（F-602）：决策链新→旧，≤100 条；audit 层需 store 有 listAudits 读通道。
     *  runId（F-601）：时间线收窄到该 run 的事件，audit 行无 run 归属仍按任务全量。 */
    'fleet.why': {
      input: { taskId: string; runId?: string }
      output: { taskId: string; chain: FleetWhyChainEntry[] }
    }
    /**
     * 板首屏计时上报（D13）：name 只允许两个口径，ms 必须是有限且不小于 0 的数字。
     * 合法输入写一条 kind='board.metric' 审计（detail 含 { name, ms }）；非法输入被 worker 拒绝。
     */
    'fleet.reportMetric': {
      input: { name: 'first-frame-ms' | 'first-data-frame-ms'; ms: number }
      output: { ok: true }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging needs an interface
  interface PluginPanelEvents {
    /** worker `orca.panels.post('fleet.state', snapshot)`：全量替换，不搞增量。 */
    'fleet.state': FleetSnapshot
  }
}
