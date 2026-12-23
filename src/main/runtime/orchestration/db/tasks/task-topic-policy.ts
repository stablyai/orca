import type { OrchestrationDb } from '../orchestration-db'

type TaskTopicPolicyStorageRow = {
  task_id: string
  run_id: string
  publishes: string
  subscribes: string
}

export type TaskTopicPolicy = {
  taskId: string
  runId: string
  publishes: string[]
  subscribes: string[]
}

/** Additive schema for per-Task topic publish/subscribe grants and task-delete cleanup. */
export const TASK_TOPIC_POLICY_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS task_topic_policies (
  task_id       TEXT PRIMARY KEY,
  run_id        TEXT NOT NULL,
  publishes     TEXT NOT NULL DEFAULT '[]',
  subscribes    TEXT NOT NULL DEFAULT '[]',
  updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_task_topic_policies_run ON task_topic_policies(run_id);

-- Separate additive trigger: existing installs already own trg_tasks_delete_additive_lifecycle,
-- and CREATE TRIGGER IF NOT EXISTS cannot update that older body during upgrade.
CREATE TRIGGER IF NOT EXISTS trg_tasks_delete_topic_policy
AFTER DELETE ON tasks
BEGIN
  DELETE FROM task_topic_policies WHERE task_id = OLD.id;
END;
`

/** Decode a persisted JSON topic list column into validated string entries. */
function parseStoredTopics(raw: string): string[] {
  const parsed: unknown = JSON.parse(raw)
  return Array.isArray(parsed)
    ? parsed.filter((item): item is string => typeof item === 'string')
    : []
}

/** Map a task_topic_policies database row into the public TaskTopicPolicy shape. */
function exposePolicy(row: TaskTopicPolicyStorageRow): TaskTopicPolicy {
  return {
    taskId: row.task_id,
    runId: row.run_id,
    publishes: parseStoredTopics(row.publishes),
    subscribes: parseStoredTopics(row.subscribes)
  }
}

/** Replace one Task's publish and subscribe topic policy after verifying Run ownership. */
export function setTaskTopicPolicy(
  this: OrchestrationDb,
  policy: TaskTopicPolicy
): TaskTopicPolicy {
  const task = this.getTask(policy.taskId)
  if (!task || task.run_id !== policy.runId) {
    throw new Error(`Task ${policy.taskId} must belong to run ${policy.runId}`)
  }

  this.db
    .prepare(
      `INSERT INTO task_topic_policies (task_id, run_id, publishes, subscribes, updated_at)
       VALUES (?, ?, ?, ?, datetime('now'))
       ON CONFLICT(task_id) DO UPDATE SET
         run_id = excluded.run_id,
         publishes = excluded.publishes,
         subscribes = excluded.subscribes,
         updated_at = datetime('now')`
    )
    .run(
      policy.taskId,
      policy.runId,
      JSON.stringify(policy.publishes),
      JSON.stringify(policy.subscribes)
    )

  return policy
}

/** Return the stored topic policy for a Task, or undefined when none was declared. */
export function getTaskTopicPolicy(
  this: OrchestrationDb,
  taskId: string
): TaskTopicPolicy | undefined {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the projection exactly matches task_topic_policies.
  const row = this.db
    .prepare(
      'SELECT task_id, run_id, publishes, subscribes FROM task_topic_policies WHERE task_id = ?'
    )
    .get(taskId) as TaskTopicPolicyStorageRow | undefined
  return row ? exposePolicy(row) : undefined
}

/** Return whether the given Task's policy explicitly grants publication to a topic. */
export function taskPublishesTopic(this: OrchestrationDb, taskId: string, topic: string): boolean {
  const row = this.db
    .prepare(
      `SELECT 1 AS allowed
       FROM task_topic_policies
       WHERE task_id = ?
         AND EXISTS (SELECT 1 FROM json_each(publishes) WHERE value = ?)
       LIMIT 1`
    )
    .get(taskId, topic)
  return row !== undefined
}

/** List Task IDs in a Run whose topic policy subscribes to the given topic. */
export function listTopicSubscriberTaskIds(
  this: OrchestrationDb,
  runId: string,
  topic: string
): string[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the query projects one TEXT task_id column.
  const rows = this.db
    .prepare(
      `SELECT policy.task_id
       FROM task_topic_policies policy
       JOIN tasks task ON task.id = policy.task_id
       WHERE policy.run_id = ?
         AND EXISTS (SELECT 1 FROM json_each(policy.subscribes) WHERE value = ?)
       ORDER BY task.created_at, policy.task_id`
    )
    .all(runId, topic) as { task_id: string }[]
  return rows.map((row) => row.task_id)
}

export type TaskTopicPolicyMethods = {
  setTaskTopicPolicy: typeof setTaskTopicPolicy
  getTaskTopicPolicy: typeof getTaskTopicPolicy
  taskPublishesTopic: typeof taskPublishesTopic
  listTopicSubscriberTaskIds: typeof listTopicSubscriberTaskIds
}

/** Attach task topic policy persistence methods to the OrchestrationDb prototype. */
export function attachTaskTopicPolicy(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    setTaskTopicPolicy,
    getTaskTopicPolicy,
    taskPublishesTopic,
    listTopicSubscriberTaskIds
  })
}
