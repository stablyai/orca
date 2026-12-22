/**
 * fleet-console SQLite 存储层（Schema v6）— node:sqlite DatabaseSync，纯 .mjs + JSDoc。
 *
 * ## 表结构
 * - _fleet_migrations  迁移账本(version PK, applied_at)。open() 幂等可重跑：已应用的版本跳过，
 *                      且版本检查在 BEGIN IMMEDIATE 事务内重读，多连接并发迁移也安全。
 * - tasks              任务主表。id = rowid（INTEGER PRIMARY KEY AUTOINCREMENT，计数永不复用）；
 *                      task_id = 'T-<id>' 展示短 id（UNIQUE；先插 NULL 行取 rowid 再回填，同事务完成）。
 *                      idempotency_key UNIQUE（多行 NULL 互不冲突）→ 同 key 创建返回原任务、零副作用。
 *                      turns_total / tokens_total 为累计用量列（getUsage 读取；不进 TaskRow 投影）。
 *                      v2 新增 worktree_path / pr_url / diff_stat（见 MIGRATIONS[1] 与 setTaskWorktree /
 *                      setTaskReview）：worktree_path 是 worktree 绝对路径（派发后由调度器经
 *                      runner.launch 回查 workspace.list 落库，PR 通道 task-actions 按
 *                      TaskRow.worktreePath 读取）；pr_url / diff_stat 由 setTaskReview 落库并
 *                      反映到 TaskView.review。
 *                      v3 新增 parent_task_id / depends_on（F-106 拆单）：前者是父任务展示 id
 *                      （单值，血缘标签，不参与门控）；后者是依赖的 JSON 字符串数组（依赖方向
 *                      「本任务 → 上游」）。两者只在 v3 之后存在，旧库读到的值是 NULL → 投影成
 *                      null / []（见 dependsOnFromColumn 的宽容解析）。
 * - runs               每次派发尝试一行：run_id(PK, uuid) / task_id / status / started_at /
 *                      finished_at / exit_reason。v4 起由状态迁移自动开闭（见「runs 生命周期」），
 *                      并带消耗列 base_turns / base_tokens / turns / tokens。startRun/finishRun
 *                      仍保留为显式扩展 API（同一套 SQL）。
 * - events             任务时间线：task_id / kind / payload(JSON 文本) / at / run_id，id 自增。
 *                      transitionTask 在同一事务写 kind='transition'，payload 含 from/to/reason/actor/detail。
 *                      v5 起带 run 归属（F-601 事件可按 run 查询，见「events 的 run 归属」）。
 * - interventions      人工干预记录（批准/驳回/注入/暂停）：task_id / kind / detail(JSON 文本) / at。
 * - audit              worker 侧审计，append-only：kind / detail(JSON 文本) / at；无任何 update/delete 路径。
 * - kv                 运行时键值：key(PK) / value(JSON 文本)；迁移完成后写入 schema_version。
 *
 * ## 约定与语义决定
 * - 时间一律 new Date().toISOString()（UTC ISO 字符串）；数值列 null = 未知。
 * - 所有方法为 async 包装同步 sqlite 调用（内部无 await，原子性由单语句或事务边界保证）。
 * - 跨进程并发：WAL + busy_timeout(5s) + 写操作 BEGIN IMMEDIATE。
 * - claimNextQueued 的“在跑数”口径 = running + wait_review（真正占住 agent 槽位的状态）。
 *   queued 不计入名额：审批入队不限量，若 queued 占名额，一旦队列任务数超过限额，
 *   候选任务本身会把计数顶满导致调度永久饿死。countActive 仍按契约返回 ACTIVE_STATUSES 全量
 *   （含 queued，供看板与限额展示）。契约原文“在跑数”即此口径。
 * - D8 饿死可见性（listSlotOccupancy，契约外只读扩展）：按项目返回占槽任务（running + wait_review，
 *   同上口径）、被挡的 queued 条数与最早排队时刻。判定「项目名额被占满」是调度器/展示层的事，
 *   store 只提供事实，不读 projectLimit。v5 之上没有新表/新列，SCHEMA_VERSION 保持 5。
 * - F-106 拆单门控（同在 claimNextQueued）：候选按 id 升序逐个先过 dependencyGate，
 *   depends_on 未全部 done 的 queued 任务直接跳过（留在队列，不占名额、不报错），继续看后面的
 *   候选，所以队首的阻塞任务不会顶死后来的可跑任务。上游 failed 时下游不会自动失败，
 *   一直等人工驳回/续跑把上游推回 done——不写 dependency_blocked 审计：claim 每个 tick 都会
 *   重跑，落审计会把 audit 表刷成噪声（取舍见 PRD F-106 交付报告）。
 * - runs 生命周期（F-303 run 消耗）：任务进入 running（claimNextQueued 或 transitionTask）时开一行，
 *   记下当时的累计用量做基线；离开 running（wait_review / failed / paused / queued）时收口，
 *   exit_reason 取迁移 reason，turns / tokens 写「累计值 − 基线」的本次消耗。同一任务最多一行
 *   未收口（finished_at IS NULL），重复开闭都按这个前提幂等处理。收口之后才回流的用量（TUI 的
 *   listSessions 常在 wait_review 之后才补齐）不会追记到已收口的 run 上——那一轮的真实观测值仍在
 *   tasks.turns_total / tokens_total 里，run 记的是「收口时刻已知的消耗」。
 * - events 的 run 归属（F-601 事件可按 run 查询，v5）：transitionTask 落的 transition 事件随
 *   runs 生命周期盖章——进 running 归新开的行（已有未收口行则归它），离开 running 归收口的行；
 *   其余迁移与 appendEvent 调用方不显式传 runId 时保持 NULL（派发前的事件没有归属，不虚造）。
 *   同一任务两轮派发（超时续跑/人工重派）的事件因此可按 runId 分开查。
 * - events 的入账幂等（D83，v6）：`opts.dedupKey` 给定的行走 (task_id, kind, dedup_key) 唯一索引，
 *   重复写返回首行 + `deduped: true`，不再落第二条。这是 terminal.read 无游标重读的最后一道闸——
 *   orca-runner 的内存去重窗口在 worker 重启后必然清零，只有库里的键跨进程有效。部分索引只约束
 *   带键的行，**存量行 dedup_key 恒为 NULL、一条不动**（删重复是破坏性操作，需用户拍板）。
 *   runs.charged_turns / charged_tokens 是同一件事的用量侧：本轮高水位单调抬升，
 *   `turns_total += max(0, 观测 − 高水位)`，所以一轮里的重复 result 加账 0（见 creditRunUsage）。
 *   读数在 countEventDuplicates（全库重复行数，按 payload 内容分组，能同时看见存量老账与新增回归）。
 * - transitionTask 时间戳规则：进入 queued 清空 startedAt/finishedAt（重新排队）；
 *   进入 running 写 startedAt；进入 done/failed 写 finishedAt。
 * - createTask 默认值：projectId='default'、agentKind='claude-code'、timeoutSec=1800
 *   （契约注“护栏，默认 1800”；显式传 null 则存 null）。
 */

import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import {
  ACTIVE_STATUSES,
  TASK_STATUSES,
  canTransition,
  dependencyGate,
  findDependencyCycle,
  formatDependencyCycle,
  normalizeDependsOn
} from '../../shared/fleet-core.mjs'

/** 当前 schema 版本；等于 MIGRATIONS 的最高版本，同时写入 kv.schema_version。 */
export const SCHEMA_VERSION = 6

const DEFAULT_PROJECT_ID = 'default'
const DEFAULT_AGENT_KIND = 'claude-code'
const DEFAULT_TIMEOUT_SEC = 1800

/** 领取名额口径：占住 agent 槽位的状态（见模块 JSDoc“claimNextQueued 的在跑数口径”）。 */
const SLOT_STATUSES = ['running', 'wait_review']

/** 被挡的一方：占槽查询（listSlotOccupancy）里唯一非 holders 的计入状态。 */
const QUEUED_STATUS = 'queued'

const SLOT_PLACEHOLDERS = SLOT_STATUSES.map(() => '?').join(', ')
/** listSlotOccupancy 的取行范围：占槽 + 排队（其余状态既不是挡人的也不是被挡的）。 */
const OCCUPANCY_PLACEHOLDERS = [...SLOT_STATUSES, QUEUED_STATUS].map(() => '?').join(', ')
const ACTIVE_PLACEHOLDERS = ACTIVE_STATUSES.map(() => '?').join(', ')

/** 审计读通道（F-406）默认与上限：读的是全局流，不给无界的 ORDER BY id DESC。 */
const AUDIT_READ_LIMIT = 200
const AUDIT_READ_MAX_LIMIT = 1000

/**
 * 审计读取条数：有限正整数才生效，其余（缺省/0/负数/NaN/Infinity/非数值）一律回默认。
 * @param {unknown} value
 * @returns {number}
 */
function clampAuditLimit(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 1
    ? Math.min(Math.floor(value), AUDIT_READ_MAX_LIMIT)
    : AUDIT_READ_LIMIT
}

/**
 * 事件来源（payload.source）：写入侧只认这四类。source 落在 payload JSON 而不是 events 加列，
 * 是因为生产库已在 v5，加列必须带迁移，本轮不做；JSON 字段对老库零成本。
 */
export const EVENT_SOURCES = Object.freeze(['scheduler', 'host', 'user', 'agent'])

/**
 * D83 幂等键的长度上限。键是「run 归属 | 内容散列 | 行内后缀」拼出来的短串（见 fleet-scheduler 的
 * headlessDedupKey），256 足够；设上限是为了让一条脏终端输出不能把索引键撑成无界大字段。
 */
export const EVENT_DEDUP_KEY_MAX = 256

/** 老事件没有 source 时读取侧的统一口径（写入侧不会产出它）。 */
export const EVENT_SOURCE_UNKNOWN = 'unknown'

/**
 * 事件来源读取（宽容）：payload.source 是四类之一才原样返回，老事件缺字段/脏值一律视为未知。
 * 绝不抛错——一条老事件不该让整条时间线读不出来。
 * @param {{ payload?: unknown }|null|undefined} event
 * @returns {'scheduler'|'host'|'user'|'agent'|'unknown'}
 */
export function eventSourceOf(event) {
  const source =
    event?.payload && typeof event.payload === 'object' ? event.payload.source : undefined
  return EVENT_SOURCES.includes(source) ? source : EVENT_SOURCE_UNKNOWN
}

/**
 * @type {Array<{ version: number, sql?: string, apply?: (conn: DatabaseSync) => void }>}
 * 幂等迁移：每条只应用一次，可重复执行。sql 与 apply 二选一（apply 用于需要存在性守卫的加列）。
 */
const MIGRATIONS = [
  {
    version: 1,
    sql: `
      CREATE TABLE IF NOT EXISTS tasks (
        id              INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id         TEXT UNIQUE,
        title           TEXT NOT NULL,
        prompt          TEXT NOT NULL,
        project_id      TEXT NOT NULL,
        status          TEXT NOT NULL,
        agent_kind      TEXT NOT NULL,
        base            TEXT,
        branch          TEXT,
        worktree_name   TEXT,
        idempotency_key TEXT UNIQUE,
        timeout_sec     INTEGER,
        max_turns       INTEGER,
        budget_usd      REAL,
        resumed_count   INTEGER NOT NULL DEFAULT 0,
        turns_total     INTEGER,
        tokens_total    INTEGER,
        started_at      TEXT,
        finished_at     TEXT,
        created_at      TEXT NOT NULL,
        updated_at      TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS runs (
        run_id      TEXT PRIMARY KEY,
        task_id     TEXT NOT NULL REFERENCES tasks(task_id),
        status      TEXT NOT NULL,
        started_at  TEXT,
        finished_at TEXT,
        exit_reason TEXT
      );

      CREATE TABLE IF NOT EXISTS events (
        id      INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id TEXT NOT NULL REFERENCES tasks(task_id),
        kind    TEXT NOT NULL,
        payload TEXT,
        at      TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS interventions (
        id      INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id TEXT NOT NULL REFERENCES tasks(task_id),
        kind    TEXT NOT NULL,
        detail  TEXT,
        at      TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS audit (
        id     INTEGER PRIMARY KEY AUTOINCREMENT,
        kind   TEXT NOT NULL,
        detail TEXT,
        at     TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS kv (
        key   TEXT PRIMARY KEY,
        value TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_tasks_status_id ON tasks(status, id);
      CREATE INDEX IF NOT EXISTS idx_tasks_project ON tasks(project_id, status);
      CREATE INDEX IF NOT EXISTS idx_tasks_idempotency ON tasks(idempotency_key);
      CREATE INDEX IF NOT EXISTS idx_events_task_id ON events(task_id, id);
    `
  },
  {
    // v2：worker 数据面。真机已有 v1 库（fleet.db 带数据），ALTER TABLE ADD COLUMN 对存量行填 NULL，
    // 不迁移数据、不锁长事务；幂等由 _fleet_migrations 账本保证。
    version: 2,
    sql: `
      ALTER TABLE tasks ADD COLUMN worktree_path TEXT;
      ALTER TABLE tasks ADD COLUMN pr_url TEXT;
      ALTER TABLE tasks ADD COLUMN diff_stat TEXT;
    `
  },
  {
    // v3：F-106 拆单（依赖门控）。同样是「加列不搬数据」。
    // 列存在性守卫的理由与 kv 守卫一致（见 migrate() 里那段注释）：账本被手工清过、或老库早被
    // 手工补过同名列时，裸 ALTER 会抛 duplicate column name 把 open() 整体打崩——迁移在旧库上
    // 永远不许崩，所以逐列查 PRAGMA table_info，缺哪列补哪列。
    version: 3,
    apply: (conn) => {
      const columns = new Set(
        conn
          .prepare('PRAGMA table_info(tasks)')
          .all()
          .map((c) => c.name)
      )
      for (const [name, type] of [
        ['parent_task_id', 'TEXT'],
        ['depends_on', 'TEXT']
      ]) {
        if (columns.has(name)) {continue}
        conn.exec(`ALTER TABLE tasks ADD COLUMN ${name} ${type};`)
      }
    }
  },
  {
    // v4：F-303 run 消耗。runs 加基线列 + 收口消耗列，存量行（含手工 startRun 写的）保持 NULL。
    version: 4,
    apply: (conn) => {
      // 迁移在旧库上永远不许崩（见 v3 注释）：比 v1 更早的库里没有 runs 表，先补一张再逐列加。
      conn.exec(`
        CREATE TABLE IF NOT EXISTS runs (
          run_id      TEXT PRIMARY KEY,
          task_id     TEXT NOT NULL REFERENCES tasks(task_id),
          status      TEXT NOT NULL,
          started_at  TEXT,
          finished_at TEXT,
          exit_reason TEXT
        );
      `)
      const columns = new Set(
        conn
          .prepare('PRAGMA table_info(runs)')
          .all()
          .map((c) => c.name)
      )
      for (const [name, type] of [
        ['base_turns', 'INTEGER'],
        ['base_tokens', 'INTEGER'],
        ['turns', 'INTEGER'],
        ['tokens', 'INTEGER']
      ]) {
        if (columns.has(name)) {continue}
        conn.exec(`ALTER TABLE runs ADD COLUMN ${name} ${type};`)
      }
    }
  },
  {
    // v5：F-601 事件可按 run 查询。events 加可空归属列 + run 查询索引（索引姿势对齐 v1 的
    // idx_events_task_id）；存量事件无法事后判定归属哪一轮，保持 NULL。列守卫同 v3/v4（见 v3 注释）。
    version: 5,
    apply: (conn) => {
      const columns = new Set(
        conn
          .prepare('PRAGMA table_info(events)')
          .all()
          .map((c) => c.name)
      )
      if (!columns.has('run_id')) {conn.exec('ALTER TABLE events ADD COLUMN run_id TEXT;')}
      conn.exec('CREATE INDEX IF NOT EXISTS idx_events_task_run ON events(task_id, run_id);')
    }
  },
  {
    // v6（D83）：事件回流的**入账幂等键**。terminal.read 无游标，同一批终端输出会被下一轮重读；
    // 原先只有 orca-runner 的内存去重窗口挡这一手——窗口比读窗小（512 < 800）会逐出老键，
    // worker 重启更是整体清零，于是同一件事落 N 条行、turns_total 累加 N 次（真机 659/8778 = 7.51%，
    // T-95 / T-103 各把一轮用量记了两遍）。内存判据不可持久，所以幂等必须落在写入侧：
    // 带 dedup_key 的行受 (task_id, kind, dedup_key) 唯一约束，重复写即被拒（见 appendEvent）。
    // 部分索引（WHERE dedup_key IS NOT NULL）是刻意的：**存量行一律 NULL**，既不受约束、
    // 也不必回填——本单不动那 659 行（删重复是破坏性操作，需用户拍板）。
    // runs.charged_turns / charged_tokens 记「本轮已入账的高水位」，让 headless_result 的用量
    // 在一轮里只记一次（见 creditRunUsage）。列守卫同 v3/v4/v5。
    version: 6,
    apply: (conn) => {
      const eventColumns = new Set(
        conn
          .prepare('PRAGMA table_info(events)')
          .all()
          .map((c) => c.name)
      )
      if (!eventColumns.has('dedup_key')) {conn.exec('ALTER TABLE events ADD COLUMN dedup_key TEXT;')}
      conn.exec(
        'CREATE UNIQUE INDEX IF NOT EXISTS idx_events_dedup ON events(task_id, kind, dedup_key) WHERE dedup_key IS NOT NULL;'
      )
      conn.exec(`
        CREATE TABLE IF NOT EXISTS runs (
          run_id      TEXT PRIMARY KEY,
          task_id     TEXT NOT NULL REFERENCES tasks(task_id),
          status      TEXT NOT NULL,
          started_at  TEXT,
          finished_at TEXT,
          exit_reason TEXT
        );
      `)
      const runColumns = new Set(
        conn
          .prepare('PRAGMA table_info(runs)')
          .all()
          .map((c) => c.name)
      )
      for (const [name, type] of [
        ['charged_turns', 'INTEGER'],
        ['charged_tokens', 'INTEGER']
      ]) {
        if (runColumns.has(name)) {continue}
        conn.exec(`ALTER TABLE runs ADD COLUMN ${name} ${type};`)
      }
    }
  }
]

/** @returns {string} UTC ISO 时间戳 */
const nowIso = () => new Date().toISOString()

/**
 * @param {string|null|undefined} text 数据库里存的 JSON 文本
 * @returns {object|null|string} 解析失败时原样返回文本
 */
function parseJson(text) {
  if (text == null) {return null}
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

/** @param {unknown} value @param {string} field */
function asCount(value, field) {
  if (value == null) {return null}
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new TypeError(`fleet-store: usage.${field} 必须是有限数字或 null`)
  }
  return value
}

/**
 * 「字符串或 null」可选字段 patch 的公共校验：undefined = 保持不变；null / 字符串 = 写入；其它抛 TypeError。
 * @param {object} patch
 * @param {Array<{ key: string, column: string }>} fields
 * @returns {Array<[string, string|null]>} [column, value] 对（只含 patch 里显式给出的字段）
 */
function stringPatchEntries(patch, fields) {
  const entries = []
  for (const { key, column } of fields) {
    const value = patch?.[key]
    if (value === undefined) {continue}
    if (value !== null && typeof value !== 'string') {
      throw new TypeError(`fleet-store: patch.${key} 必须是字符串或 null`)
    }
    entries.push([column, value])
  }
  return entries
}

/** @param {string|null} taskId */
function notFound(taskId) {
  return new Error(`fleet-store: task ${taskId ?? '(null)'} 不存在`)
}

/**
 * depends_on 列的宽容解析（读路径）：NULL / 非法 JSON / 非数组 / 脏元素一律按「无依赖」处理，
 * 不抛错——读路径炸掉会让整个看板空白，宁可少一层门控也不能把已跑的任务变不见。
 * 写路径用 requireDependsOn（严格），两者故意不同。
 * @param {unknown} raw
 * @returns {string[]}
 */
function dependsOnFromColumn(raw) {
  if (raw == null) {return []}
  return normalizeDependsOn(typeof raw === 'string' ? parseJson(raw) : raw)
}

/**
 * dependsOn 入参的严格校验（写路径）：必须是数组、每项非空字符串，去重保序。
 * 与 normalizeDependsOn 的宽容归一不同：入口给脏值要当场报错，静默丢一条依赖边等于让任务提前启动。
 * @param {unknown} value
 * @param {string} field 出错消息里引用的字段名
 * @returns {string[]}
 */
function requireDependsOn(value, field) {
  if (!Array.isArray(value)) {
    throw new TypeError(`fleet-store: ${field} 必须是任务 id 字符串数组（收到 ${String(value)}）`)
  }
  /** @type {string[]} */
  const ids = []
  for (const item of value) {
    if (typeof item !== 'string' || item.trim() === '') {
      throw new TypeError(`fleet-store: ${field} 每一项必须是非空字符串（收到 ${String(item)}）`)
    }
    if (!ids.includes(item)) {ids.push(item)}
  }
  return ids
}

/**
 * base（worktree 起点 ref）落库前的兜底校验——正解在入口层（task-actions.validateBaseRef），
 * 这里是第二道闸：任何绕过 fleet.createTask 直调 store.createTask 的调用方（回填、未来的
 * 批量导入）也不能把路径穿越/选项注入写进 tasks.base。规则与入口层同型（收紧不放宽）：
 * 只放行 A-Za-z0-9._@/- 组成的 ref + 至多一个 ~n/^n 修订后缀，拒空串/空白控制字符/前导 "-"/
 * ".."/反斜杠/":"、"@{" 与白名单外字符/超 200 字符。抛错发生在开事务之前，不留半条记录。
 * @param {unknown} value @returns {string|null}
 */
function requireBaseShape(value) {
  if (value === undefined || value === null) {return null}
  if (typeof value !== 'string') {
    throw new TypeError(`fleet-store: input.base 必须是字符串或 null（收到 ${typeof value}）`)
  }
  const shown = JSON.stringify(value.slice(0, 60))
  const invalid =
    value === '' ||
    value.length > 200 ||
    /[\x00-\x20\x7f]/.test(value) ||
    value.startsWith('-') ||
    value.includes('..') ||
    !/^[A-Za-z0-9._@/-]+(?:[\^~][0-9]+)?$/.test(value) ||
    value.includes('//') ||
    value.endsWith('/') ||
    value.endsWith('.') ||
    value.endsWith('.lock') ||
    value.split('/').some((seg) => seg.startsWith('.'))
  if (invalid) {
    throw new TypeError(
      `fleet-store: input.base 需是 1..200 字符的 git 起点 ref（分支/标签/commit/HEAD，可带至多一个 ~n/^n 修订后缀）：拒绝空串、空白/控制字符、前导 "-"、".."、反斜杠、":"、"@{" 及白名单外字符（收到 ${shown}）`
    )
  }
  return value
}

/**
 * 把 tasks 表行映射为契约 TaskRow（snake_case → camelCase）。
 * @param {{ task_id: string, title: string, prompt: string, project_id: string, status: string,
 *   agent_kind: string, base: string|null, branch: string|null, worktree_name: string|null,
 *   worktree_path: string|null, pr_url: string|null, diff_stat: string|null,
 *   parent_task_id: string|null, depends_on: string|null,
 *   idempotency_key: string|null, timeout_sec: number|null, max_turns: number|null,
 *   budget_usd: number|null, resumed_count: number, started_at: string|null,
 *   finished_at: string|null, created_at: string, updated_at: string }} row
 */
function mapTask(row) {
  return {
    id: row.task_id,
    title: row.title,
    prompt: row.prompt,
    projectId: row.project_id,
    status: row.status,
    agentKind: row.agent_kind,
    base: row.base,
    branch: row.branch,
    worktreeName: row.worktree_name,
    worktreePath: row.worktree_path,
    prUrl: row.pr_url,
    diffStat: row.diff_stat,
    parentTaskId: row.parent_task_id ?? null,
    dependsOn: dependsOnFromColumn(row.depends_on),
    idempotencyKey: row.idempotency_key,
    timeoutSec: row.timeout_sec,
    maxTurns: row.max_turns,
    budgetUsd: row.budget_usd,
    resumedCount: row.resumed_count,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

/**
 * 创建 fleet store。打开并迁移数据库是惰性的：显式 open() 或首次方法调用都会触发。
 * @param {string} dbPath SQLite 文件路径（也支持 ':memory:'）
 * @returns {Promise<FleetStore>}
 */
export async function createFleetStore(dbPath) {
  if (typeof dbPath !== 'string' || dbPath.length === 0) {
    throw new TypeError('fleet-store: dbPath 必须是非空字符串')
  }

  /** @type {{ db: DatabaseSync|null, closed: boolean, stmts: Map<string, import('node:sqlite').StatementSync> }} */
  const state = { db: null, closed: false, stmts: new Map() }

  /**
   * 取当前连接；未打开则打开并迁移。
   * @returns {DatabaseSync}
   */
  function db() {
    if (state.closed) {throw new Error('fleet-store: store 已关闭')}
    if (!state.db) {
      const conn = new DatabaseSync(dbPath, { enableForeignKeyConstraints: true })
      conn.exec('PRAGMA journal_mode = WAL;')
      conn.exec('PRAGMA busy_timeout = 5000;')
      conn.exec('PRAGMA foreign_keys = ON;')
      conn.exec('PRAGMA synchronous = NORMAL;')
      state.db = conn
      migrate(conn)
    }
    return state.db
  }

  /**
   * 幂等迁移：账本检查在 BEGIN IMMEDIATE 内重读，多连接并发 open 不冲突。
   * @param {DatabaseSync} conn
   */
  function migrate(conn) {
    conn.exec(
      'CREATE TABLE IF NOT EXISTS _fleet_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);'
    )
    conn.exec('BEGIN IMMEDIATE;')
    try {
      const applied = new Set(
        conn
          .prepare('SELECT version FROM _fleet_migrations')
          .all()
          .map((r) => Number(r.version))
      )
      const appliedAt = nowIso()
      for (const m of MIGRATIONS) {
        if (applied.has(m.version)) {continue}
        if (m.apply) {m.apply(conn)}
        else {conn.exec(m.sql)}
        conn
          .prepare('INSERT INTO _fleet_migrations (version, applied_at) VALUES (?, ?)')
          .run(m.version, appliedAt)
      }
      conn.exec('COMMIT;')
      // kv 可能缺席：账本已记 v1 但 kv 是后来才补进 v1 SQL 的旧安装（F-603 崩溃恢复要求迁移永不在旧库上崩）。
      conn.exec('CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);')
      conn
        .prepare(
          'INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value;'
        )
        .run('schema_version', JSON.stringify(SCHEMA_VERSION))
    } catch (err) {
      try {
        conn.exec('ROLLBACK;')
      } catch {
        /* 事务可能已回滚 */
      }
      throw err
    }
  }

  /**
   * 取预编译语句（按 sql 缓存；动态 IN 子句按占位符数量自然分档缓存）。
   * @param {string} sql
   * @returns {import('node:sqlite').StatementSync}
   */
  function stmt(sql) {
    let s = state.stmts.get(sql)
    if (!s) {
      s = db().prepare(sql)
      state.stmts.set(sql, s)
    }
    return s
  }

  /**
   * 写事务（BEGIN IMMEDIATE）；fn 抛错则 ROLLBACK 后重抛。
   * @template T
   * @param {() => T} fn 同步函数（sqlite 调用全部是同步的）
   * @returns {T}
   */
  function tx(fn) {
    db().exec('BEGIN IMMEDIATE;')
    try {
      const out = fn()
      db().exec('COMMIT;')
      return out
    } catch (err) {
      try {
        db().exec('ROLLBACK;')
      } catch {
        /* 事务可能已回滚 */
      }
      throw err
    }
  }

  /** @param {string} taskId @returns {{ id: number, task_id: string, [k: string]: any }} */
  function requireTaskRow(taskId) {
    if (typeof taskId !== 'string' || taskId.length === 0) {throw notFound(taskId)}
    const row = stmt('SELECT * FROM tasks WHERE task_id = ?').get(taskId)
    if (!row) {throw notFound(taskId)}
    return row
  }

  /**
   * 依赖引用校验（须在写事务内调用：读的是本事务已写入的状态）。
   * 缺失的 id 一次全列出来——只报第一个会让调用方改一次撞一次。
   * @param {string[]} ids @param {string} label 出错消息里的字段描述
   */
  function requireExistingTaskIds(ids, label) {
    const missing = []
    for (const id of ids) {
      if (stmt('SELECT 1 AS hit FROM tasks WHERE task_id = ?').get(id)) {continue}
      if (!missing.includes(id)) {missing.push(id)}
    }
    if (missing.length > 0) {
      throw new Error(`fleet-store: ${label} 引用的任务不存在：${missing.join('、')}`)
    }
  }

  /**
   * 当前库的依赖边表（事务内读，看得见本事务尚未提交的行），供 findDependencyCycle 的 DFS。
   * @returns {(id: string) => string[]}
   */
  function dependencyEdges() {
    /** @type {Map<string, string[]>} */
    const edges = new Map()
    for (const row of stmt('SELECT task_id, depends_on FROM tasks').all()) {
      edges.set(row.task_id, dependsOnFromColumn(row.depends_on))
    }
    return (id) => edges.get(id) ?? []
  }

  /**
   * 开一行 run（F-303 run 消耗）。同一任务只允许一行未收口，已有则 no-op 返回那行的 run_id
   * （F-601：调用方要拿它给事件盖归属）。基线取调用时刻任务的累计用量，收口时按差值算本轮消耗。
   * 须在写事务内调用。
   * @param {string} taskId
   * @param {{ startedAt: string, baseTurns: number|null, baseTokens: number|null, status?: string }} init
   * @returns {string}
   */
  function openRunRow(taskId, init) {
    const existing = stmt('SELECT run_id FROM runs WHERE task_id = ? AND finished_at IS NULL').get(
      taskId
    )
    if (existing) {return existing.run_id}
    const runId = randomUUID()
    stmt(
      `INSERT INTO runs (run_id, task_id, status, started_at, finished_at, exit_reason, base_turns, base_tokens)
       VALUES (?, ?, ?, ?, NULL, NULL, ?, ?)`
    ).run(runId, taskId, init.status ?? 'running', init.startedAt, init.baseTurns, init.baseTokens)
    return runId
  }

  /**
   * 收口该任务未收口的 run：exit_reason 取状态迁移的 reason，turns / tokens 写「累计 − 基线」。
   * 累计为 NULL 时消耗列保持 NULL（未知就是未知，不拿 0 冒充真实消耗）。须在写事务内调用。
   * @param {string} taskId
   * @param {string} status 收口时任务的状态
   * @param {string|null} exitReason
   * @param {string} at
   * @returns {string|null} 收口行的 run_id（F-601 事件归属用）；无可收口行返回 null
   */
  function closeRunRow(taskId, status, exitReason, at) {
    const run = stmt(
      `SELECT run_id, base_turns, base_tokens FROM runs
       WHERE task_id = ? AND finished_at IS NULL ORDER BY started_at DESC, run_id DESC LIMIT 1`
    ).get(taskId)
    if (!run) {return null}
    const task = stmt('SELECT turns_total, tokens_total FROM tasks WHERE task_id = ?').get(taskId)
    /** @returns {number|null} */
    const delta = (total, base) =>
      total == null ? null : Math.max(0, Number(total) - Number(base ?? 0))
    stmt(
      'UPDATE runs SET status = ?, finished_at = ?, exit_reason = ?, turns = ?, tokens = ? WHERE run_id = ?'
    ).run(
      status,
      at,
      exitReason,
      delta(task?.turns_total, run.base_turns),
      delta(task?.tokens_total, run.base_tokens),
      run.run_id
    )
    return run.run_id
  }

  /**
   * @typedef {Object} FleetRun
   * @property {string} runId
   * @property {string} taskId
   * @property {string} status
   * @property {string|null} startedAt
   * @property {string|null} finishedAt
   * @property {string|null} exitReason
   * @property {number|null} baseTurns
   * @property {number|null} baseTokens
   * @property {number|null} turns 本轮消耗（收口时刻已知）
   * @property {number|null} tokens
   */

  /**
   * @typedef {Object} FleetStore
   * @property {number} SCHEMA_VERSION
   * @property {() => Promise<void>} open
   * @property {() => Promise<void>} close
   * @property {(input: any) => Promise<any>} createTask
   * @property {(taskId: string) => Promise<any|null>} getTask
   * @property {(filter?: { projectId?: string, status?: string|string[] }) => Promise<any[]>} listTasks
   * @property {(taskId: string, to: string, meta?: { reason?: string, actor?: string, detail?: object }) => Promise<any>} transitionTask
   * @property {(taskId: string, patch?: { base?: string|null, branch?: string|null, worktreeName?: string|null, worktreePath?: string|null }) => Promise<any>} setTaskWorktree
   * @property {(taskId: string, patch?: { prUrl?: string|null, diffStat?: string|null }) => Promise<any>} setTaskReview
   * @property {(taskId: string, dependsOn: string[]|null) => Promise<any>} setTaskDependencies
   * @property {(limits: { projectLimit: number, globalLimit: number }) => Promise<any|null>} claimNextQueued
   * @property {(projectId?: string) => Promise<{ active: number }>} countActive
   * @property {((projectId?: string) => Promise<Array<{ projectId: string, holders: Array<{ taskId: string, status: string, updatedAt: string|null, title: string }>, blockedCount: number, oldestQueuedAt: string|null }>>)} [listSlotOccupancy]
   * @property {(taskId: string, kind: string, payload?: object|null, opts?: { runId?: string|null, source?: 'scheduler'|'host'|'user'|'agent', dedupKey?: string|null }) => Promise<{ id: number, taskId: string, kind: string, payload: object|null, at: string, runId: string|null, deduped?: boolean }>} appendEvent
   * @property {(taskId: string, opts?: { runId?: string|null }) => Promise<Array<{ id: number, taskId: string, kind: string, payload: object|null, at: string, runId: string|null }>>} listEvents
   * @property {(taskId: string, usage?: { turns?: number|null, tokens?: number|null }) => Promise<void>} updateUsage
   * @property {(taskId: string, runId: string|null, usage?: { turns?: number|null, tokens?: number|null }) => Promise<{ turns: number, tokens: number }>} creditRunUsage D83 本轮高水位入账（幂等）
   * @property {(taskId: string, eventId: number, payload: object) => Promise<any|null>} setEventPayload D83 launched 补记就地更新
   * @property {() => Promise<{ groups: number, rows: number, maxCopies: number, total: number }>} countEventDuplicates D83 重复行读数
   * @property {(taskId: string) => Promise<number>} bumpResumedCount
   * @property {(taskId: string) => Promise<{ turns: number|null, tokens: number|null }>} getUsage
   * @property {(taskId: string, kind: string, detail?: object|null) => Promise<{ id: number, taskId: string, kind: string, detail: object|null, at: string }>} recordIntervention
   * @property {(kind: string, detail?: object|null) => Promise<{ id: number, kind: string, detail: object|null, at: string }>} appendAudit
   * @property {(options?: { taskId?: string, limit?: number }) => Promise<Array<{ id: number, kind: string, detail: object|string|null, at: string }>>} listAudits
   * @property {(taskId: string, init?: { status?: string, startedAt?: string }) => Promise<{ runId: string, startedAt: string }>} startRun
   * @property {(runId: string, fin?: { status?: string, exitReason?: string|null, finishedAt?: string }) => Promise<{ runId: string, status: string, finishedAt: string, exitReason: string|null }>} finishRun
   * @property {(taskId: string) => Promise<FleetRun[]>} listRuns
   * @property {(key: string, value: unknown) => Promise<void>} kvSet
   * @property {(key: string) => Promise<any>} kvGet
   */

  const store = {
    SCHEMA_VERSION,

    /** 打开数据库并执行迁移；可重复调用（幂等）。 */
    async open() {
      migrate(db())
    },

    /** 关闭连接；重复调用为 no-op。关闭后所有方法抛错。 */
    async close() {
      if (state.db) {
        try {
          state.db.close()
        } finally {
          state.db = null
          state.stmts.clear()
        }
      }
      state.closed = true
    },

    /**
     * 创建任务，初始 pending_approval。同一 idempotencyKey 的后续调用返回已存在任务，
     * 不产生任何副作用（不消耗 id 计数、不写 events）。
     * F-106 拆单：dependsOn（上游全部 done 才允许被 claimNextQueued 认领）与 parentTaskId
     * （单值血缘标签，不参与门控）写入前校验引用存在；环检测在拿到新 task_id 之后跑
     * （自己的 id 只有那时才知道），成环即抛错、事务回滚，不留半条边。
     * @param {{ title: string, prompt: string, projectId?: string, agentKind?: string,
     *   base?: string|null, branch?: string|null, worktreeName?: string|null,
     *   parentTaskId?: string|null, dependsOn?: string[]|null,
     *   timeoutSec?: number|null, maxTurns?: number|null, budgetUsd?: number|null,
     *   idempotencyKey?: string|null }} input
     */
    async createTask(input) {
      if (!input || typeof input !== 'object') {throw new TypeError('fleet-store: input 必须是对象')}
      const title = input.title
      const prompt = input.prompt
      if (typeof title !== 'string' || title.length === 0)
        {throw new TypeError('fleet-store: input.title 必须是非空字符串')}
      if (typeof prompt !== 'string' || prompt.length === 0)
        {throw new TypeError('fleet-store: input.prompt 必须是非空字符串')}
      if (
        input.idempotencyKey != null &&
        (typeof input.idempotencyKey !== 'string' || input.idempotencyKey.length === 0)
      ) {
        throw new TypeError('fleet-store: input.idempotencyKey 必须是非空字符串或 null')
      }
      // base 兜底闸（第二道，主校验在 fleet.createTask 入口）：抛错在 tx 之前，不留半条任务。
      const base = requireBaseShape(input.base)
      // 依赖/父任务的形状校验（引用是否存在的校验必须在事务里做，见下）。
      const dependsOn =
        input.dependsOn === undefined || input.dependsOn === null
          ? []
          : requireDependsOn(input.dependsOn, 'input.dependsOn')
      let parentTaskId = null
      if (input.parentTaskId !== undefined && input.parentTaskId !== null) {
        if (typeof input.parentTaskId !== 'string' || input.parentTaskId.trim() === '') {
          throw new TypeError('fleet-store: input.parentTaskId 必须是非空字符串或 null')
        }
        parentTaskId = input.parentTaskId
      }
      const projectId = input.projectId ?? DEFAULT_PROJECT_ID
      const agentKind = input.agentKind ?? DEFAULT_AGENT_KIND
      const timeoutSec = input.timeoutSec === undefined ? DEFAULT_TIMEOUT_SEC : input.timeoutSec
      const now = nowIso()

      try {
        return tx(() => {
          if (input.idempotencyKey != null) {
            const existing = stmt('SELECT * FROM tasks WHERE idempotency_key = ?').get(
              input.idempotencyKey
            )
            if (existing) {return mapTask(existing)}
          }
          // 引用存在性先查（插入前）：新任务自己的 id 还不存在，所以这里查到的缺失一定是外部 id。
          requireExistingTaskIds(
            parentTaskId ? [...dependsOn, parentTaskId] : dependsOn,
            'input.dependsOn/parentTaskId'
          )
          // task_id 依赖 rowid（'T-<rowid>'）：先插 NULL 再回填，同一事务内完成。
          const info = stmt(`
            INSERT INTO tasks
              (task_id, title, prompt, project_id, status, agent_kind, base, branch, worktree_name,
               parent_task_id, depends_on,
               idempotency_key, timeout_sec, max_turns, budget_usd, resumed_count,
               started_at, finished_at, created_at, updated_at)
            VALUES (NULL, ?, ?, ?, 'pending_approval', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, NULL, ?, ?)
          `).run(
            title,
            prompt,
            projectId,
            agentKind,
            base,
            input.branch ?? null,
            input.worktreeName ?? null,
            parentTaskId,
            dependsOn.length > 0 ? JSON.stringify(dependsOn) : null,
            input.idempotencyKey ?? null,
            timeoutSec,
            input.maxTurns ?? null,
            input.budgetUsd ?? null,
            now,
            now
          )
          const rowId = Number(info.lastInsertRowid)
          const taskId = `T-${rowId}`
          stmt('UPDATE tasks SET task_id = ? WHERE id = ?').run(taskId, rowId)
          // 环检测放在 id 落地之后：depends_on 里写到自己（'T-<新 id>'）也算环。
          // 抛错 → tx 回滚，刚才那行连同依赖边一起消失。
          const cycle = findDependencyCycle(taskId, dependsOn, dependencyEdges())
          if (cycle !== null) {
            throw new Error(`fleet-store: 循环依赖 ${formatDependencyCycle(cycle)}，拒绝创建任务`)
          }
          const row = stmt('SELECT * FROM tasks WHERE id = ?').get(rowId)
          return mapTask(row)
        })
      } catch (err) {
        // 跨进程竞态兜底：唯一键冲突（理论上 BEGIN IMMEDIATE 已串行化，几乎不可达）→ 返回已存在任务。
        if (
          input.idempotencyKey != null &&
          /UNIQUE constraint failed: tasks\.idempotency_key/.test(String(err?.message))
        ) {
          const existing = stmt('SELECT * FROM tasks WHERE idempotency_key = ?').get(
            input.idempotencyKey
          )
          if (existing) {return mapTask(existing)}
        }
        throw err
      }
    },

    /** @param {string} taskId @returns {Promise<any|null>} */
    async getTask(taskId) {
      const row = stmt('SELECT * FROM tasks WHERE task_id = ?').get(taskId)
      return row ? mapTask(row) : null
    },

    /**
     * @param {{ projectId?: string, status?: string|string[] }} [filter]
     * @returns {Promise<any[]>} 按 updatedAt 倒序（同值按 id 倒序兜底）
     */
    async listTasks(filter = {}) {
      /** @type {string[]} */
      const where = []
      /** @type {any[]} */
      const params = []
      if (filter?.projectId != null) {
        where.push('project_id = ?')
        params.push(filter.projectId)
      }
      if (filter?.status != null) {
        const statuses = Array.isArray(filter.status) ? filter.status : [filter.status]
        if (statuses.length === 0) {return []}
        for (const s of statuses) {
          if (!TASK_STATUSES.includes(s)) {
            throw new TypeError(`fleet-store: listTasks 未知状态 ${String(s)}`)
          }
        }
        where.push(`status IN (${statuses.map(() => '?').join(', ')})`)
        params.push(...statuses)
      }
      const sql = `SELECT * FROM tasks ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY updated_at DESC, id DESC`
      return stmt(sql)
        .all(...params)
        .map(mapTask)
    },

    /**
     * 校验状态机后迁移；非法迁移抛错（消息含 from→to）。
     * 同一事务内写一条 events（kind='transition'，payload 含 from/to/reason/actor/detail）。
     * @param {string} taskId
     * @param {string} to
     * @param {{ reason?: string, actor?: string, detail?: object }} [meta]
     */
    async transitionTask(taskId, to, meta = {}) {
      if (!TASK_STATUSES.includes(to)) {
        throw new TypeError(`fleet-store: 未知目标状态 ${String(to)}`)
      }
      const now = nowIso()
      return tx(() => {
        const row = requireTaskRow(taskId)
        const from = row.status
        if (!canTransition(from, to)) {
          throw new Error(
            `fleet-store: 非法状态迁移 ${from}→${to}（task=${taskId}，见 TASK_TRANSITIONS）`
          )
        }
        // 时间戳规则：进 queued 重排清时间；进 running 记开始；进 done/failed 记结束。
        let startedAt = row.started_at
        let finishedAt = row.finished_at
        if (to === 'queued') {
          startedAt = null
          finishedAt = null
        } else if (to === 'running') {
          startedAt = now
        } else if (to === 'done' || to === 'failed') {
          finishedAt = now
        }
        stmt(
          'UPDATE tasks SET status = ?, started_at = ?, finished_at = ?, updated_at = ? WHERE id = ?'
        ).run(to, startedAt, finishedAt, now, row.id)
        const payload = {
          from,
          to,
          reason: meta?.reason ?? null,
          actor: meta?.actor ?? null,
          detail: meta?.detail ?? null
        }
        // runs 生命周期（F-303）：进 running 开一行（或复用未收口的行），离开 running 收一行
        // （reason 即退出原因）。先算归属再落事件（F-601）：这条 transition 盖在进/出的那行 run 上，
        // 其余迁移（前后都没有 run）为 NULL。
        let eventRunId = null
        if (to === 'running') {
          eventRunId = openRunRow(taskId, {
            startedAt: now,
            baseTurns: row.turns_total,
            baseTokens: row.tokens_total
          })
        } else if (from === 'running') {
          eventRunId = closeRunRow(taskId, to, payload.reason, now)
        }
        stmt('INSERT INTO events (task_id, kind, payload, at, run_id) VALUES (?, ?, ?, ?, ?)').run(
          taskId,
          'transition',
          JSON.stringify(payload),
          now,
          eventRunId
        )
        return mapTask(stmt('SELECT * FROM tasks WHERE id = ?').get(row.id))
      })
    },

    /**
     * 落库派发产物：branch / worktreeName / worktreePath（worktree 绝对路径）/ base（基线）。
     * 调度器在 runner.launch 成功后调用（launch 从 workspace.list 回查真实值）；undefined 字段
     * 保持不变，null 清空。PR 通道（worker/host/task-actions.mjs）按 TaskRow.worktreePath 读取。
     * base 的两个来源由调度器判定（PRD 决议 22b，见 fleet-scheduler.mjs launchClaimed）：调用方
     * 显式给的落库即权威（调度器不会再传 base 覆盖它），缺省时写宿主建完 worktree、终端启动前
     * 回查到的 head（fork 点观测值，不是猜基线）——fleet.diff / change_summary 都靠它才有基线可比。
     * @param {string} taskId
     * @param {{ base?: string|null, branch?: string|null, worktreeName?: string|null, worktreePath?: string|null }} patch
     * @returns {Promise<any>} 更新后的 TaskRow
     */
    async setTaskWorktree(taskId, patch = {}) {
      const entries = stringPatchEntries(patch, [
        { key: 'base', column: 'base' },
        { key: 'branch', column: 'branch' },
        { key: 'worktreeName', column: 'worktree_name' },
        { key: 'worktreePath', column: 'worktree_path' }
      ])
      if (entries.length === 0)
        {return this.getTask(taskId).then((row) => {
          if (!row) throw notFound(taskId)
          return row
        })}
      const now = nowIso()
      return tx(() => {
        const row = requireTaskRow(taskId)
        const sets = [...entries.map(([c]) => `${c} = ?`), 'updated_at = ?'].join(', ')
        stmt(`UPDATE tasks SET ${sets} WHERE id = ?`).run(...entries.map(([, v]) => v), now, row.id)
        return mapTask(stmt('SELECT * FROM tasks WHERE id = ?').get(row.id))
      })
    },

    /**
     * PR 通道评审产物落库（契约名固定，调用方 worker/host/task-actions.mjs）：patch =
     * { prUrl?: string|null, diffStat?: string|null }，持久化到 tasks.pr_url / diff_stat，
     * observer 投影到 TaskView.review。undefined 字段保持不变，null 清空（diffStat 清空后
     * 回落到自动计算的 git diff --shortstat）。全部缺省为 no-op（返回当前行，不碰 updated_at）。
     * @param {string} taskId
     * @param {{ prUrl?: string|null, diffStat?: string|null }} patch
     * @returns {Promise<any>} 更新后的 TaskRow
     */
    async setTaskReview(taskId, patch = {}) {
      if (patch === null || typeof patch !== 'object') {
        throw new TypeError('fleet-store: setTaskReview patch 必须是对象')
      }
      const entries = stringPatchEntries(patch, [
        { key: 'prUrl', column: 'pr_url' },
        { key: 'diffStat', column: 'diff_stat' }
      ])
      if (entries.length === 0) {
        const row = requireTaskRow(taskId)
        return mapTask(row)
      }
      const now = nowIso()
      return tx(() => {
        const row = requireTaskRow(taskId)
        const sets = [...entries.map(([c]) => `${c} = ?`), 'updated_at = ?'].join(', ')
        stmt(`UPDATE tasks SET ${sets} WHERE id = ?`).run(...entries.map(([, v]) => v), now, row.id)
        return mapTask(stmt('SELECT * FROM tasks WHERE id = ?').get(row.id))
      })
    },

    /**
     * 改依赖边（F-106 拆单的唯一「补边」入口）：整组替换 depends_on。校验链与 createTask 同一套
     * （形状 → 引用存在 → 自引用/环），任一不过就抛错、事务回滚，原依赖边保持不变。
     * 为什么需要它而不是只在 createTask 里查环：新任务的 id 由 rowid 现算，创建时它不可能已被
     * 别的任务引用，所以「A→B→A」这种环只有事后再补一条边才可能成形——那正是拆单会用到的动作。
     * @param {string} taskId
     * @param {string[]|null} dependsOn null / [] = 清空依赖
     * @returns {Promise<any>} 更新后的 TaskRow
     */
    async setTaskDependencies(taskId, dependsOn) {
      const ids =
        dependsOn === null || dependsOn === undefined
          ? []
          : requireDependsOn(dependsOn, 'dependsOn')
      const now = nowIso()
      return tx(() => {
        const row = requireTaskRow(taskId)
        if (ids.includes(row.task_id)) {
          throw new Error(
            `fleet-store: 循环依赖 ${formatDependencyCycle([row.task_id, row.task_id])}，不能依赖自己`
          )
        }
        requireExistingTaskIds(ids, 'dependsOn')
        stmt('UPDATE tasks SET depends_on = ?, updated_at = ? WHERE id = ?').run(
          ids.length > 0 ? JSON.stringify(ids) : null,
          now,
          row.id
        )
        const cycle = findDependencyCycle(row.task_id, ids, dependencyEdges())
        if (cycle !== null) {
          throw new Error(`fleet-store: 循环依赖 ${formatDependencyCycle(cycle)}，拒绝改动依赖`)
        }
        return mapTask(stmt('SELECT * FROM tasks WHERE id = ?').get(row.id))
      })
    },

    /**
     * 原子领取：BEGIN IMMEDIATE 内按 id 升序（= 创建顺序）扫描 queued 任务，
     * 命中第一个满足「依赖全部 done 且项目在跑数 < projectLimit 且全局在跑数 < globalLimit」的候选，
     * 置 running + startedAt 后返回；无候选返回 null。
     * 「在跑数」= running + wait_review（queued 不占名额，见模块 JSDoc）。
     * F-106：依赖门控在名额判定之前——被依赖卡住的候选既不派发也不该把后面的候选挤掉。
     * @param {{ projectLimit: number, globalLimit: number }} limits
     * @returns {Promise<any|null>}
     */
    async claimNextQueued(limits) {
      const projectLimit = limits?.projectLimit
      const globalLimit = limits?.globalLimit
      if (!Number.isFinite(projectLimit) || projectLimit < 0) {
        throw new TypeError('fleet-store: limits.projectLimit 必须是非负数字')
      }
      if (!Number.isFinite(globalLimit) || globalLimit < 0) {
        throw new TypeError('fleet-store: limits.globalLimit 必须是非负数字')
      }
      const now = nowIso()
      return tx(() => {
        const candidates = stmt("SELECT * FROM tasks WHERE status = 'queued' ORDER BY id ASC").all()
        // 状态快照一次（本事务内一致）：门控按候选逐个查会把 O(n) 次 COUNT 变成 O(n×依赖数) 次查询。
        const statusById = new Map(
          stmt('SELECT task_id, status FROM tasks')
            .all()
            .map((r) => [r.task_id, r.status])
        )
        for (const cand of candidates) {
          const gate = dependencyGate(
            dependsOnFromColumn(cand.depends_on),
            (id) => statusById.get(id) ?? null
          )
          if (!gate.ok) {continue}
          const projSlots = stmt(
            `SELECT COUNT(*) AS n FROM tasks WHERE status IN (${SLOT_PLACEHOLDERS}) AND project_id = ?`
          ).get(...SLOT_STATUSES, cand.project_id).n
          if (projSlots >= projectLimit) {continue}
          const globalSlots = stmt(
            `SELECT COUNT(*) AS n FROM tasks WHERE status IN (${SLOT_PLACEHOLDERS})`
          ).get(...SLOT_STATUSES).n
          if (globalSlots >= globalLimit) {continue}
          stmt(
            "UPDATE tasks SET status = 'running', started_at = ?, updated_at = ? WHERE id = ?"
          ).run(now, now, cand.id)
          // 认领即开 run（F-303）：这里不走 transitionTask，所以要自己开一行。
          openRunRow(cand.task_id, {
            startedAt: now,
            baseTurns: cand.turns_total,
            baseTokens: cand.tokens_total
          })
          return mapTask(stmt('SELECT * FROM tasks WHERE id = ?').get(cand.id))
        }
        return null
      })
    },

    /**
     * ACTIVE_STATUSES 内的数量（含 queued；契约口径，供看板/限额展示）。
     * @param {string} [projectId] 省略 = 全局
     * @returns {Promise<{ active: number }>}
     */
    async countActive(projectId) {
      if (projectId != null) {
        const n = stmt(
          `SELECT COUNT(*) AS n FROM tasks WHERE status IN (${ACTIVE_PLACEHOLDERS}) AND project_id = ?`
        ).get(...ACTIVE_STATUSES, projectId).n
        return { active: Number(n) }
      }
      const n = stmt(
        `SELECT COUNT(*) AS n FROM tasks WHERE status IN (${ACTIVE_PLACEHOLDERS})`
      ).get(...ACTIVE_STATUSES).n
      return { active: Number(n) }
    },

    /**
     * （契约外扩展，只读）占槽明细 —— D8「并发饿死要让人看见」的唯一数据源。
     *
     * 口径与 claimNextQueued 完全一致：**占槽 = running + wait_review**（SLOT_STATUSES），
     * `queued` 是被挡的一方（不计入 holders，只累计 blockedCount），pending_approval / paused /
     * failed / done 两边都不算。所以 `holders.length >= projectLimit` 就是「该项目名额已被占满」。
     *
     * - holders 按 updatedAt 升序（同值按 rowid 升序）= 挂得最久的排最前，展示「最长 X 小时」直接取首条。
     * - `oldestQueuedAt` 取该项目 queued 行最早的「排队起点」。queued 任务的 updatedAt 就是
     *   进入 queued 的那次迁移时刻（transitionTask 统一刷 updated_at），比 createdAt 更准
     *   （人工驳回→重排队会把 createdAt 留在过去）；updatedAt 缺失（理论不该发生）退回 createdAt，
     *   两者都缺则 null，调用方按「时长未知」处理，不虚报 0。
     * - 只返回「至少有一条占槽或排队任务」的项目；全是终态的项目没有可说之处。
     * - 纯读，不开事务、不落任何表；不做限额判断（projectLimit 是调度器配置，不是存储事实）。
     * @param {string} [projectId] 省略 = 全部项目
     * @returns {Promise<Array<{
     *   projectId: string,
     *   holders: Array<{ taskId: string, status: string, updatedAt: string|null, title: string }>,
     *   blockedCount: number,
     *   oldestQueuedAt: string|null
     * }>>}
     */
    async listSlotOccupancy(projectId) {
      const where = [`status IN (${OCCUPANCY_PLACEHOLDERS})`]
      /** @type {any[]} */
      const params = [...SLOT_STATUSES, QUEUED_STATUS]
      if (projectId != null) {
        where.push('project_id = ?')
        params.push(projectId)
      }
      const rows = stmt(
        `SELECT id, task_id, title, status, project_id, updated_at, created_at FROM tasks
         WHERE ${where.join(' AND ')} ORDER BY updated_at ASC, id ASC`
      ).all(...params)
      /** @type {Map<string, any>} */
      const byProject = new Map()
      for (const row of rows) {
        let entry = byProject.get(row.project_id)
        if (!entry) {
          entry = { projectId: row.project_id, holders: [], blockedCount: 0, oldestQueuedAt: null }
          byProject.set(row.project_id, entry)
        }
        if (row.status === QUEUED_STATUS) {
          entry.blockedCount += 1
          const at = row.updated_at ?? row.created_at ?? null
          if (
            typeof at === 'string' &&
            (entry.oldestQueuedAt === null || at < entry.oldestQueuedAt)
          ) {
            entry.oldestQueuedAt = at
          }
          continue
        }
        entry.holders.push({
          taskId: row.task_id,
          status: row.status,
          updatedAt: row.updated_at ?? null,
          title: row.title ?? ''
        })
      }
      return [...byProject.values()].sort((a, b) =>
        a.projectId < b.projectId ? -1 : a.projectId > b.projectId ? 1 : 0
      )
    },

    /**
     * 追加任务时间线事件。opts.runId（F-601）：调用方真的知道归属哪次派发才传（如调度器
     * 派发路径拿到 claim 自动开行的 run_id）；不传/非字符串一律 NULL——派发前的事件没有
     * 归属，不虚造 run。
     * opts.source 记「这条事件是谁写的」：只认 scheduler / host / user / agent，写进
     * payload.source（老事件没这个字段，读取侧用 eventSourceOf 归一为未知）。不传则保持旧形状，
     * 不硬塞一个假来源。
     *
     * **opts.dedupKey（D83 入账幂等）**：调用方为「同一件事」给出同一个稳定串（建议用 run 归属
     * 做前缀，跨轮的同内容事件才算两条真事件）。给了就走 (task_id, kind, dedup_key) 唯一索引：
     * 撞了不再插第二条，返回**已存在那行** + `deduped: true`（首次写者赢，时间线保序）。
     * 返回值多出的 `deduped` 是纯增量字段，false = 这次真的落了一行。没给 key 的行不受约束，
     * 形状与返回值与旧版逐字相同（存量 659 行重复因此原样留在库里，本单不删）。
     * @param {string} taskId
     * @param {string} kind 如 'launched'|'output'|'transition'|'timeout'|'intervention'
     * @param {object|null} [payload]
     * @param {{ runId?: string|null, source?: 'scheduler'|'host'|'user'|'agent', dedupKey?: string|null }} [opts]
     * @returns {Promise<{ id: number, taskId: string, kind: string, payload: object|null, at: string, runId: string|null, deduped?: boolean }>}
     */
    async appendEvent(taskId, kind, payload = null, opts = {}) {
      if (typeof kind !== 'string' || kind.length === 0) {
        throw new TypeError('fleet-store: kind 必须是非空字符串')
      }
      const source = opts?.source
      if (source !== undefined && !EVENT_SOURCES.includes(source)) {
        throw new TypeError(`fleet-store: opts.source 必须是 ${EVENT_SOURCES.join(' / ')} 之一`)
      }
      const runId = typeof opts?.runId === 'string' && opts.runId !== '' ? opts.runId : null
      const dedupKey =
        typeof opts?.dedupKey === 'string' && opts.dedupKey !== ''
          ? opts.dedupKey.slice(0, EVENT_DEDUP_KEY_MAX)
          : null
      const at = nowIso()
      requireTaskRow(taskId)
      const storedPayload =
        source === undefined
          ? payload
          : { ...(payload && typeof payload === 'object' ? payload : {}), source }
      const json = storedPayload == null ? null : JSON.stringify(storedPayload)
      if (dedupKey === null) {
        const info = stmt(
          'INSERT INTO events (task_id, kind, payload, at, run_id) VALUES (?, ?, ?, ?, ?)'
        ).run(taskId, kind, json, at, runId)
        return {
          id: Number(info.lastInsertRowid),
          taskId,
          kind,
          payload: storedPayload ?? null,
          at,
          runId
        }
      }
      return tx(() => {
        const info = stmt(
          'INSERT INTO events (task_id, kind, payload, at, run_id, dedup_key) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING'
        ).run(taskId, kind, json, at, runId, dedupKey)
        if (info.changes > 0) {
          return {
            id: Number(info.lastInsertRowid),
            taskId,
            kind,
            payload: storedPayload ?? null,
            at,
            runId,
            deduped: false
          }
        }
        // 撞键：把首次落的那行原样交回去，调用方据此（deduped=true）跳过用量与状态副作用。
        const hit = stmt(
          'SELECT id, task_id, kind, payload, at, run_id FROM events WHERE task_id = ? AND kind = ? AND dedup_key = ?'
        ).get(taskId, kind, dedupKey)
        return {
          id: Number(hit.id),
          taskId: hit.task_id,
          kind: hit.kind,
          payload: parseJson(hit.payload) ?? null,
          at: hit.at,
          runId: hit.run_id ?? null,
          deduped: true
        }
      })
    },

    /**
     * D83 入账幂等：headless_result 的用量按 **run** 记账，一个单调高水位取代「来一条事件加一次」。
     * `tasks.turns_total += max(0, 观测值 − 本轮已入账的高水位)`，高水位同步抬到观测值。
     * 于是同一轮里重复回流 / 后到的更小的 result 行一律加账 0（真机 T-95 的 13+5=18、
     * T-103 的 67+15=82 回到 13 / 67），而跨轮续跑因为每轮一行 runs、各自从 0 起算，照常累加
     * （对照 T-18：三轮 2/2/3 合计 7，与修复前逐字相同）。
     * runId 缺失或该行不存在（内存替身 store / 收口后才回流）时退回 updateUsage 的增量语义——
     * 判不出轮次就照旧记账，绝不静默丢账。
     * @param {string} taskId
     * @param {string|null} runId
     * @param {{ turns?: number|null, tokens?: number|null }} usage 观测到的**本轮绝对值**
     * @returns {Promise<{ turns: number, tokens: number }>} 本次真正入账的增量
     */
    async creditRunUsage(taskId, runId, usage = {}) {
      const turns = asCount(usage?.turns, 'turns')
      const tokens = asCount(usage?.tokens, 'tokens')
      if (turns == null && tokens == null) {return { turns: 0, tokens: 0 }}
      const run =
        typeof runId === 'string' && runId !== ''
          ? stmt(
              'SELECT charged_turns, charged_tokens FROM runs WHERE run_id = ? AND task_id = ?'
            ).get(runId, taskId)
          : null
      if (!run) {
        await this.updateUsage(taskId, { turns, tokens })
        return { turns: turns ?? 0, tokens: tokens ?? 0 }
      }
      const turnsDelta = turns == null ? 0 : Math.max(0, turns - Number(run.charged_turns ?? 0))
      const tokensDelta = tokens == null ? 0 : Math.max(0, tokens - Number(run.charged_tokens ?? 0))
      if (turnsDelta === 0 && tokensDelta === 0) {return { turns: 0, tokens: 0 }}
      tx(() => {
        stmt(
          `UPDATE runs SET charged_turns = COALESCE(charged_turns, 0) + ?,
             charged_tokens = COALESCE(charged_tokens, 0) + ? WHERE run_id = ?`
        ).run(turnsDelta, tokensDelta, runId)
        stmt(
          'UPDATE tasks SET turns_total = COALESCE(turns_total, 0) + ?, tokens_total = COALESCE(tokens_total, 0) + ?, updated_at = ? WHERE task_id = ?'
        ).run(turnsDelta, tokensDelta, nowIso(), taskId)
      })
      return { turns: turnsDelta, tokens: tokensDelta }
    },

    /**
     * D83：就地改写一条事件的 payload（不做 append-only 的通用通道，唯一合法用途是
     * launched 的 `sessionId: null → 真 id` 补记——「一条一运行」，轮询拿到会话后更新同一条
     * 而不是再插一条，见 fleet-scheduler.captureHeadlessSessionId 与审计 §48.26）。
     * 只按 (task_id, id) 定位，别的任务改不到；改不到行返回 null（并发/已清理都按没这条算）。
     * @param {string} taskId @param {number} eventId @param {object} payload
     * @returns {Promise<{ id: number, taskId: string, kind: string, payload: object|null, at: string, runId: string|null }|null>}
     */
    async setEventPayload(taskId, eventId, payload) {
      if (!Number.isInteger(eventId) || eventId <= 0) {return null}
      if (payload === null || typeof payload !== 'object') {
        throw new TypeError('fleet-store: setEventPayload payload 必须是对象')
      }
      return tx(() => {
        const info = stmt('UPDATE events SET payload = ? WHERE id = ? AND task_id = ?').run(
          JSON.stringify(payload),
          eventId,
          taskId
        )
        if (info.changes === 0) {return null}
        const row = stmt(
          'SELECT id, task_id, kind, payload, at, run_id FROM events WHERE id = ?'
        ).get(eventId)
        return {
          id: Number(row.id),
          taskId: row.task_id,
          kind: row.kind,
          payload: parseJson(row.payload),
          at: row.at,
          runId: row.run_id ?? null
        }
      })
    },

    /**
     * D83 可观测读数：**全库**重复事件行数（不是单任务）。口径与审计 §48.26 逐字一致——
     * 按 (task_id, kind, payload) 分组，`groups` = 出现多于一次的组合数，`rows` = 多出来的行数
     * （Σ n−1，即「重复了几行」），`maxCopies` = 最重复的那一组有几份。
     * 刻意按 **payload 内容**而不是 dedup_key 分组：存量 659 行没幂等键，只有内容口径的读数
     * 才能同时看见「老账还剩多少」与「新账有没有又漏」——修复后每次回归不必再人肉翻 events。
     * @returns {Promise<{ groups: number, rows: number, maxCopies: number, total: number }>}
     */
    async countEventDuplicates() {
      const dup = stmt(
        `SELECT COALESCE(SUM(n - 1), 0) AS rows, COUNT(*) AS groups, COALESCE(MAX(n), 0) AS max_copies
           FROM (SELECT COUNT(*) AS n FROM events GROUP BY task_id, kind, payload HAVING COUNT(*) > 1)`
      ).get()
      const total = stmt('SELECT COUNT(*) AS c FROM events').get()
      return {
        groups: Number(dup.groups) || 0,
        rows: Number(dup.rows) || 0,
        maxCopies: Number(dup.max_copies) || 0,
        total: Number(total.c) || 0
      }
    },

    /**
     * 时间线按时间正序（at 相同按 id 正序）。opts.runId（F-601 事件可按 run 查询）：只返回
     * 归属该 run 的事件；缺省/空串返回任务全量（含 run_id 为 NULL 的派发前事件）。
     * payload 原样返回：老事件没有 payload.source，取来源请走 eventSourceOf（缺省 unknown，不抛错）。
     * @param {string} taskId
     * @param {{ runId?: string|null }} [opts]
     * @returns {Promise<Array<{ id: number, taskId: string, kind: string, payload: object|null, at: string, runId: string|null }>>}
     */
    async listEvents(taskId, opts = {}) {
      const runId = typeof opts?.runId === 'string' && opts.runId !== '' ? opts.runId : null
      const rows = runId
        ? stmt(
            'SELECT id, task_id, kind, payload, at, run_id FROM events WHERE task_id = ? AND run_id = ? ORDER BY at ASC, id ASC'
          ).all(taskId, runId)
        : stmt(
            'SELECT id, task_id, kind, payload, at, run_id FROM events WHERE task_id = ? ORDER BY at ASC, id ASC'
          ).all(taskId)
      return rows.map((r) => ({
        id: Number(r.id),
        taskId: r.task_id,
        kind: r.kind,
        payload: parseJson(r.payload),
        at: r.at,
        runId: r.run_id ?? null
      }))
    },

    /**
     * 累计用量；null/缺省字段不清零（保持原值）。
     * @param {string} taskId
     * @param {{ turns?: number|null, tokens?: number|null }} usage
     */
    async updateUsage(taskId, usage = {}) {
      const turns = asCount(usage?.turns, 'turns')
      const tokens = asCount(usage?.tokens, 'tokens')
      if (turns == null && tokens == null) {return}
      /** @type {string[]} */
      const sets = []
      /** @type {any[]} */
      const params = []
      if (turns != null) {
        sets.push('turns_total = COALESCE(turns_total, 0) + ?')
        params.push(turns)
      }
      if (tokens != null) {
        sets.push('tokens_total = COALESCE(tokens_total, 0) + ?')
        params.push(tokens)
      }
      const info = stmt(
        `UPDATE tasks SET ${sets.join(', ')}, updated_at = ? WHERE task_id = ?`
      ).run(...params, nowIso(), taskId)
      if (info.changes === 0) {throw notFound(taskId)}
    },

    /** 超时护栏续跑计数 +1，返回新值。（上限 1 是护栏策略，不在存储层强制。） */
    async bumpResumedCount(taskId) {
      const info = stmt(
        'UPDATE tasks SET resumed_count = resumed_count + 1, updated_at = ? WHERE task_id = ?'
      ).run(nowIso(), taskId)
      if (info.changes === 0) {throw notFound(taskId)}
      return Number(stmt('SELECT resumed_count AS v FROM tasks WHERE task_id = ?').get(taskId).v)
    },

    /** 用量快照。 @returns {Promise<{ turns: number|null, tokens: number|null }>} */
    async getUsage(taskId) {
      const row = stmt('SELECT turns_total, tokens_total FROM tasks WHERE task_id = ?').get(taskId)
      if (!row) {throw notFound(taskId)}
      return { turns: row.turns_total, tokens: row.tokens_total }
    },

    /** 人工干预记录（批准/驳回/注入/暂停）。 */
    async recordIntervention(taskId, kind, detail = null) {
      if (typeof kind !== 'string' || kind.length === 0) {
        throw new TypeError('fleet-store: kind 必须是非空字符串')
      }
      const at = nowIso()
      requireTaskRow(taskId)
      const info = stmt(
        'INSERT INTO interventions (task_id, kind, detail, at) VALUES (?, ?, ?, ?)'
      ).run(taskId, kind, detail == null ? null : JSON.stringify(detail), at)
      return { id: Number(info.lastInsertRowid), taskId, kind, detail: detail ?? null, at }
    },

    /** worker 侧关键动作审计（派发、护栏收口等），append-only。 */
    async appendAudit(kind, detail = null) {
      if (typeof kind !== 'string' || kind.length === 0) {
        throw new TypeError('fleet-store: kind 必须是非空字符串')
      }
      const at = nowIso()
      const info = stmt('INSERT INTO audit (kind, detail, at) VALUES (?, ?, ?)').run(
        kind,
        detail == null ? null : JSON.stringify(detail),
        at
      )
      return { id: Number(info.lastInsertRowid), kind, detail: detail ?? null, at }
    },

    /**
     * （契约外扩展）记一次派发尝试。@param {string} taskId
     * @returns {Promise<{ runId: string, startedAt: string }>}
     */
    async startRun(taskId, init = {}) {
      requireTaskRow(taskId)
      const runId = randomUUID()
      const startedAt = init.startedAt ?? nowIso()
      stmt(
        'INSERT INTO runs (run_id, task_id, status, started_at, finished_at, exit_reason) VALUES (?, ?, ?, ?, NULL, NULL)'
      ).run(runId, taskId, init.status ?? 'running', startedAt)
      return { runId, startedAt }
    },

    /**
     * （契约外扩展）收口一次派发尝试。@param {string} runId
     * @returns {Promise<{ runId: string, status: string, finishedAt: string, exitReason: string|null }>}
     */
    async finishRun(runId, fin = {}) {
      const finishedAt = fin.finishedAt ?? nowIso()
      const exitReason = fin.exitReason ?? null
      const info = stmt(
        'UPDATE runs SET status = ?, finished_at = ?, exit_reason = ? WHERE run_id = ?'
      ).run(fin.status ?? 'finished', finishedAt, exitReason, runId)
      if (info.changes === 0) {throw new Error(`fleet-store: run ${runId} 不存在`)}
      return { runId, status: fin.status ?? 'finished', finishedAt, exitReason }
    },

    /** （契约外扩展）某任务的派发尝试记录，按开始时间正序（同刻按插入序）。@returns {Promise<FleetRun[]>} */
    async listRuns(taskId) {
      requireTaskRow(taskId)
      return stmt('SELECT * FROM runs WHERE task_id = ? ORDER BY started_at ASC, rowid ASC')
        .all(taskId)
        .map((r) => ({
          runId: r.run_id,
          taskId: r.task_id,
          status: r.status,
          startedAt: r.started_at ?? null,
          finishedAt: r.finished_at ?? null,
          exitReason: r.exit_reason ?? null,
          baseTurns: r.base_turns ?? null,
          baseTokens: r.base_tokens ?? null,
          turns: r.turns ?? null,
          tokens: r.tokens ?? null
        }))
    },

    /**
     * 审计流读取（F-406 的读通道）。audit 表仍是 append-only——本方法只读，没有任何
     * 更新/删除路径。默认最新优先、最多 AUDIT_READ_LIMIT 条；传 `taskId` 时在 SQL 里按
     * `detail.taskId` 过滤（`json_valid` 兜住脏行，非 JSON 的 detail 不参与匹配）。
     * @param {{ taskId?: string, limit?: number }} [options]
     * @returns {Promise<Array<{ id: number, kind: string, detail: object|string|null, at: string }>>}
     */
    async listAudits(options = {}) {
      const limit = clampAuditLimit(options?.limit)
      const taskId =
        typeof options?.taskId === 'string' && options.taskId !== '' ? options.taskId : null
      const rows = taskId
        ? stmt(
            `SELECT id, kind, detail, at FROM audit
             WHERE detail IS NOT NULL AND json_valid(detail) AND json_extract(detail, '$.taskId') = ?
             ORDER BY id DESC LIMIT ?`
          ).all(taskId, limit)
        : stmt('SELECT id, kind, detail, at FROM audit ORDER BY id DESC LIMIT ?').all(limit)
      return rows.map((r) => ({
        id: Number(r.id),
        kind: r.kind,
        detail: parseJson(r.detail),
        at: r.at
      }))
    },

    /** （契约外扩展）写 kv。@param {string} key @param {unknown} value */
    async kvSet(key, value) {
      stmt(
        'INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
      ).run(key, value === undefined ? null : JSON.stringify(value))
    },

    /** （契约外扩展）读 kv；缺失返回 null。 */
    async kvGet(key) {
      const row = stmt('SELECT value FROM kv WHERE key = ?').get(key)
      return row ? parseJson(row.value) : null
    }
  }

  return /** @type {FleetStore} */ (/** @type {unknown} */ (store))
}
