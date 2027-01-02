/**
 * Store 契约：worker/store 用 node:sqlite 实现并导出 createFleetStore(dbPath)。
 * scheduler/observer 只依赖本契约的方法集合，测试注入内存实现即可。
 * 时间一律 ISO 字符串（UTC）；数值字段 null 表示未知。
 */

/** @typedef {import('./fleet-core.mjs').TaskStatus} TaskStatus */

/**
 * @typedef {Object} TaskRow
 * @property {string} id 展示用短 id，如 'T-31'，全局唯一
 * @property {string} title
 * @property {string} prompt
 * @property {string} projectId
 * @property {TaskStatus} status
 * @property {string} agentKind 默认沿用原操作台 'claude-code'
 * @property {string|null} base
 * @property {string|null} branch
 * @property {string|null} worktreeName
 * @property {string|null} idempotencyKey 唯一索引；重复创建返回原任务
 * @property {number|null} timeoutSec 护栏，默认 1800
 * @property {number|null} maxTurns
 * @property {number|null} budgetUsd
 * @property {number} resumedCount 超时自动续跑次数，护栏上限 1
 * @property {string|null} startedAt
 * @property {string|null} finishedAt
 * @property {string} createdAt
 * @property {string} updatedAt
 */

/**
 * 创建任务入参（idempotencyKey 可选但推荐）。
 * @typedef {Object} CreateTaskInput
 * @property {string} title
 * @property {string} prompt
 * @property {string} [projectId]
 * @property {string} [agentKind]
 * @property {string|null} [base]
 * @property {number|null} [timeoutSec]
 * @property {number|null} [maxTurns]
 * @property {number|null} [budgetUsd]
 * @property {string|null} [idempotencyKey]
 */

/**
 * @interface
 * 实现不需要继承；方法签名对齐即可。
 */
export class FleetStoreContract {
  /** 打开数据库并执行迁移；可重复调用（幂等）。 */
  // @ts-ignore 契约文档
  async open() {}

  async close() {}

  /**
   * 创建任务，初始状态 pending_approval。同一 idempotencyKey 的后续调用返回已存在任务。
   * @param {CreateTaskInput} input
   * @returns {Promise<TaskRow>}
   */
  // @ts-ignore
  async createTask(input) {}

  /** @param {string} taskId @returns {Promise<TaskRow|null>} */
  // @ts-ignore
  async getTask(taskId) {}

  /**
   * @param {{ projectId?: string, status?: TaskStatus|TaskStatus[] }} [filter]
   * @returns {Promise<TaskRow[]>} 按 updatedAt 倒序
   */
  // @ts-ignore
  async listTasks(filter) {}

  /**
   * 校验状态机后迁移；非法迁移抛错。同一事务写一条事件（kind: 'transition'）。
   * @param {string} taskId
   * @param {TaskStatus} to
   * @param {{ reason?: string, actor?: string, detail?: object }} [meta]
   * @returns {Promise<TaskRow>}
   */
  // @ts-ignore
  async transitionTask(taskId, to, meta) {}

  /**
   * 原子领取：选 status='queued' 的最老任务，且其项目在跑数 < projectLimit、全局在跑数 < globalLimit，
   * 同一事务内把选中任务置为 running 并写 startedAt。无满足条件的任务返回 null。
   * @param {{ projectLimit: number, globalLimit: number }} limits
   * @returns {Promise<TaskRow|null>}
   */
  // @ts-ignore
  async claimNextQueued(limits) {}

  /**
   * @param {string} [projectId] 省略 = 全局
   * @returns {Promise<{ active: number }>} ACTIVE_STATUSES 内的数量
   */
  // @ts-ignore
  async countActive(projectId) {}

  /**
   * 追加任务时间线事件。opts.runId（F-601）：调用方知道事件归属哪次派发才传，缺省 NULL（不虚造 run）。
   * @param {string} taskId
   * @param {string} kind 如 'launched'|'output'|'transition'|'timeout'|'intervention'
   * @param {object} [payload]
   * @param {{ runId?: string|null }} [opts]
   */
  // @ts-ignore
  async appendEvent(taskId, kind, payload, opts) {}

  /**
   * 时间线按时间正序。opts.runId（F-601 事件可按 run 查询）：只回归属该 run 的事件；缺省回任务全量。
   * @returns {Promise<Array<{ id: number, taskId: string, kind: string, payload: object|null, at: string, runId: string|null }>>}
   */
  // @ts-ignore
  async listEvents(taskId, opts) {}

  /** 累计用量；null 的字段不清零。 @param {{ turns?: number|null, tokens?: number|null }} usage */
  // @ts-ignore
  async updateUsage(taskId, usage) {}

  /** 超时护栏续跑计数 +1，返回新值。 @returns {Promise<number>} */
  // @ts-ignore
  async bumpResumedCount(taskId) {}

  /** 用量快照。@returns {Promise<{ turns: number|null, tokens: number|null }>} */
  // @ts-ignore
  async getUsage(taskId) {}

  /** 人工干预记录（批准/驳回/注入/暂停）。 */
  // @ts-ignore
  async recordIntervention(taskId, kind, detail) {}

  /** worker 侧关键动作审计（派发、护栏收口等），append-only。 */
  // @ts-ignore
  async appendAudit(kind, detail) {}
}
