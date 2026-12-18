import { createHash } from 'node:crypto'
import type { BotGroup } from '../../shared/bots/bot-group'
import {
  TaskGroupBinding,
  taskGroupCanonicalJson,
  taskGroupCreateFingerprintInput,
  type TaskGroupCreate,
  type TaskGroupCreateResult,
  type TaskGroupRead,
  type TaskGroupSend
} from '../../shared/bots/task-group-api'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import { createBotGroup } from './bot-group-membership'
import type { BotGroupRuntime } from './bot-group-runtime'

/** An expected refusal from the task-group facade. Handlers translate it to invalid_argument. */
export class TaskGroupApiError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TaskGroupApiError'
  }
}

const LAUNCH_STATES = ['creating', 'active', 'deleting', 'archived'] as const
type LaunchState = (typeof LAUNCH_STATES)[number]

type LaunchRow = {
  task_id: string
  group_id: string
  request_fingerprint: string
  state: LaunchState
  launched_at: number
  deleted_at: number | null
}

type SqlStatement = {
  run(...params: unknown[]): unknown
  get(...params: unknown[]): unknown
}
type SqlDatabase = { prepare(sql: string): SqlStatement }

export function sql(groups: BotGroupRuntime): SqlDatabase {
  return (groups.runtime.getOrchestrationDb() as unknown as { db: SqlDatabase }).db
}

/** Durable launch ledger beside Orca's bot-group tables: at most one group per task id, ever.
 *  A deleted group leaves an `archived` tombstone, so a stale launcher cannot recreate it. */
export function ensureLaunchTable(groups: BotGroupRuntime): void {
  sql(groups)
    .prepare(
      `CREATE TABLE IF NOT EXISTS bot_task_group_launches (
        task_id TEXT PRIMARY KEY,
        group_id TEXT NOT NULL,
        request_fingerprint TEXT NOT NULL,
        state TEXT NOT NULL,
        launched_at INTEGER NOT NULL,
        deleted_at INTEGER
      )`
    )
    .run()
}

export function launchRow(groups: BotGroupRuntime, taskId: string): LaunchRow | undefined {
  ensureLaunchTable(groups)
  return sql(groups)
    .prepare('SELECT * FROM bot_task_group_launches WHERE task_id = ?')
    .get(taskId) as LaunchRow | undefined
}

export function sha256Hex(value: string | Uint8Array): string {
  return createHash('sha256').update(value).digest('hex')
}

/** Deterministic, opaque group id for a task id. One task id names one group record forever. */
export function taskGroupIdFor(taskId: string): string {
  const digest = sha256Hex(`orca.task-group.v1\0${taskId}`)
  return `task-group-${digest.slice(0, 32)}`
}

export function taskGroupRequestFingerprint(params: TaskGroupCreate): string {
  return sha256Hex(taskGroupCanonicalJson(taskGroupCreateFingerprintInput(params)))
}

/** Create from an approved launch request, idempotently.
 *  Same taskId + same request => the existing group and `created: false`.
 *  Same taskId + any changed field => refusal. No update/rename retry can fork the binding. */
export async function createIdempotentTaskGroup(
  groups: BotGroupRuntime,
  params: TaskGroupCreate
): Promise<TaskGroupCreateResult> {
  const groupId = taskGroupIdFor(params.taskId)
  const fingerprint = taskGroupRequestFingerprint(params)
  return runKeyedSerializedOperation(groups.queues, groupId, async () => {
    ensureLaunchTable(groups)
    const existing = groups.store.listing().find((group) => group.id === groupId)
    if (existing) {
      if (
        !existing.task ||
        existing.task.taskId !== params.taskId ||
        existing.task.requestFingerprint !== fingerprint
      ) {
        throw new TaskGroupApiError(
          `Task ${params.taskId} is already bound to a group with a different launch request.`
        )
      }
      const row = launchRow(groups, params.taskId)
      if (row?.state === 'deleting' || row?.state === 'archived') {
        throw new TaskGroupApiError(
          `Task ${params.taskId} is already archived; it cannot be launched again.`
        )
      }
      if (!row) {
        sql(groups)
          .prepare(
            "INSERT INTO bot_task_group_launches(task_id, group_id, request_fingerprint, state, launched_at, deleted_at) VALUES (?, ?, ?, 'active', ?, NULL)"
          )
          .run(params.taskId, groupId, fingerprint, Date.now())
      } else if (row.state === 'creating') {
        sql(groups)
          .prepare("UPDATE bot_task_group_launches SET state = 'active' WHERE task_id = ?")
          .run(params.taskId)
      }
      return { group: existing, created: false }
    }

    const prior = launchRow(groups, params.taskId)
    if (prior) {
      if (prior.request_fingerprint !== fingerprint) {
        throw new TaskGroupApiError(
          `Task ${params.taskId} was already used with a different launch request.`
        )
      }
      if (prior.state === 'archived') {
        throw new TaskGroupApiError(
          `Task ${params.taskId} was archived; it cannot be launched again.`
        )
      }
      throw new TaskGroupApiError(
        `Task ${params.taskId} has an unresolved launch record (${prior.state}) without its group; refusing to create a duplicate. Reconcile it with the Owner.`
      )
    }

    const now = Date.now()
    sql(groups)
      .prepare(
        "INSERT INTO bot_task_group_launches(task_id, group_id, request_fingerprint, state, launched_at, deleted_at) VALUES (?, ?, ?, 'creating', ?, NULL)"
      )
      .run(params.taskId, groupId, fingerprint, now)
    try {
      const task = TaskGroupBinding.parse({
        taskId: params.taskId,
        template: params.template,
        taskCardSha256: params.taskCardSha256,
        approval: params.approval,
        requestFingerprint: fingerprint
      })
      const group = await createBotGroup(groups, {
        name: params.groupName,
        botIds: params.botIds,
        id: groupId,
        task
      })
      sql(groups)
        .prepare("UPDATE bot_task_group_launches SET state = 'active' WHERE task_id = ?")
        .run(params.taskId)
      return { group: groups.named(group), created: true }
    } catch (error) {
      sql(groups)
        .prepare("DELETE FROM bot_task_group_launches WHERE task_id = ? AND state = 'creating'")
        .run(params.taskId)
      throw error
    }
  })
}

export function requireTaskGroup(groups: BotGroupRuntime, groupId: string): BotGroup {
  const group = groups.store.listing().find((entry) => entry.id === groupId)
  if (!group) {
    throw new TaskGroupApiError(`No task group with id ${groupId}.`)
  }
  if (!group.task) {
    throw new TaskGroupApiError(
      `Group ${groupId} is not owned by a task launch; use the owner group UI.`
    )
  }
  return group
}

/** Only task-owned groups are visible to this facade; owner-created rooms stay under bots.groups.*. */
export function listTaskGroups(groups: BotGroupRuntime): BotGroup[] {
  return groups.store.listing().filter((group) => group.task !== undefined)
}

export function readTaskGroup(groups: BotGroupRuntime, params: TaskGroupRead) {
  requireTaskGroup(groups, params.groupId)
  return groups.read(params)
}

export async function sendTaskGroupMessage(groups: BotGroupRuntime, params: TaskGroupSend) {
  requireTaskGroup(groups, params.groupId)
  // Images are deliberately not part of the task-group v1 surface.
  return groups.send(params, { local: false })
}
