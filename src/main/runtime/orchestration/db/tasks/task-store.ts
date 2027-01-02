import { OrchestrationStore } from '../orchestration-store'
import type Database from '../../../../sqlite/sync-database'
import type { DispatchStatus, TaskStatus, TaskRow } from '../orchestration-records'
import { buildOrchestrationTaskDisplayMetadata } from '../../../../../shared/orchestration/orchestration-task-display'
import { generateId } from '../generated-id'
import type { TaskRuntimeLineageRow } from '../run-list-page'
import {
  beginLifecycleWriteTransaction,
  commitLifecycleWriteTransaction,
  rollbackLifecycleWriteTransaction,
  transitionLifecycleWithDb
} from '../lifecycle-transition'
import { OrchestrationError } from '../../orchestration-error'
import { selectColumns, TASK_COLUMNS } from '../row-column-lists'
import {
  REMOTE_DISPATCH_LAST_FAILURE,
  REMOTE_DISPATCH_STATUS
} from '../dispatch-context/dispatch-links-by-id'
import { TASK_CREATOR_COLUMN_LIST, taskCreatorJoinSql } from '../task-creator-lineage'
import {
  countTasksByStatus,
  countTasksWithStatus,
  listTaskIdsByStatus,
  type TaskStatusCounts
} from './task-status-queries'

// Explicit projections make hot task lookups and coordinator polls cacheable.
const TASK_COLUMN_LIST = selectColumns(TASK_COLUMNS)

// Hoist the explicit lineage query to reuse its statement-cache entry.
const TASK_RUNTIME_LINEAGE_SQL = `SELECT ${selectColumns(TASK_COLUMNS, 't')},
         ${TASK_CREATOR_COLUMN_LIST}
       FROM tasks t
       ${taskCreatorJoinSql('?')}
       WHERE t.id = ?`

type TaskWithDispatchRow = TaskRow & {
  assignee_handle: string | null
  dispatch_id: string | null
  /** The latest attempt's outcome, here or on a paired server; both are null unless that attempt failed. */
  failed_attempt_status: Extract<DispatchStatus, 'failed' | 'circuit_broken'> | null
  last_failure: string | null
}

const UPDATE_TASK_DEPS_SAVEPOINT = 'update_task_deps'

export class TaskStore extends OrchestrationStore {
  createTask(task: {
    /** Set only for a Task placed on a paired server: one ID for it here and there, from the start's retry key. */
    id?: string
    spec: string
    taskTitle?: string
    displayName?: string
    deps?: string[]
    parentId?: string
    createdByTerminalHandle?: string
    createdByPaneKey?: string
    createdByProcessIncarnation?: string
    createdByRunGeneration?: number
    runId?: string
  }): TaskRow {
    const runId = task.runId
    if (!runId) {
      throw new Error('Run is required')
    }
    this.orchestration.runs.requireRun(runId)
    if (task.parentId) {
      const parent = this.getTask(task.parentId)
      if (!parent || parent.run_id !== runId) {
        throw new Error(`Parent task ${task.parentId} must belong to run ${runId}`)
      }
    }
    for (const depId of task.deps ?? []) {
      const dependency = this.getTask(depId)
      if (!dependency || dependency.run_id !== runId) {
        throw new Error(`Dependency task ${depId} must belong to run ${runId}`)
      }
    }
    const id = task.id ?? generateId('task')
    const depsJson = JSON.stringify(task.deps ?? [])
    const display = buildOrchestrationTaskDisplayMetadata({
      spec: task.spec,
      taskTitle: task.taskTitle,
      displayName: task.displayName
    })
    this.db
      .prepare(
        `INSERT INTO tasks (
         id, run_id, parent_id, created_by_terminal_handle, created_by_pane_key,
         created_by_process_incarnation, created_by_run_generation,
         task_title, display_name, spec, status, deps
       ) VALUES (
         ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
         CASE WHEN EXISTS (
           SELECT 1
           FROM json_each(?) requested
           LEFT JOIN tasks dependency ON dependency.id = requested.value
           WHERE dependency.id IS NULL
              OR dependency.run_id <> ?
              OR dependency.status <> 'completed'
         ) THEN 'pending' ELSE 'ready' END,
         ?
       )`
      )
      .run(
        id,
        runId,
        task.parentId ?? null,
        task.createdByTerminalHandle ?? null,
        task.createdByPaneKey ?? null,
        task.createdByProcessIncarnation ?? null,
        task.createdByRunGeneration ?? null,
        display.taskTitle || null,
        display.displayName || null,
        task.spec,
        depsJson,
        runId,
        depsJson
      )
    return this.db.prepare(`SELECT ${TASK_COLUMN_LIST} FROM tasks WHERE id = ?`).get(id) as TaskRow
  }

  // Read creator Dispatch proof with the Task; runtime still verifies current pane/process identity.
  getTask(id: string): TaskRow | undefined

  getTask(id: string, dispatchRunId: string): TaskRuntimeLineageRow | undefined

  getTask(id: string, dispatchRunId?: string): TaskRow | TaskRuntimeLineageRow | undefined {
    if (dispatchRunId === undefined) {
      return this.db.prepare(`SELECT ${TASK_COLUMN_LIST} FROM tasks WHERE id = ?`).get(id) as
        | TaskRow
        | undefined
    }
    return this.db.prepare(TASK_RUNTIME_LINEAGE_SQL).get(dispatchRunId, id) as
      | TaskRuntimeLineageRow
      | undefined
  }

  listTasks(filter?: { status?: TaskStatus; ready?: boolean; runId?: string }): TaskRow[] {
    const runWhere = filter?.runId ? 'run_id = ? AND ' : ''
    const runParams: Database.BindValue[] = filter?.runId ? [filter.runId] : []
    if (filter?.ready) {
      return this.db
        .prepare(
          `SELECT ${TASK_COLUMN_LIST} FROM tasks WHERE ${runWhere}status = 'ready' ORDER BY created_at`
        )
        .all(...runParams) as TaskRow[]
    }
    if (filter?.status) {
      return this.db
        .prepare(
          `SELECT ${TASK_COLUMN_LIST} FROM tasks WHERE ${runWhere}status = ? ORDER BY created_at`
        )
        .all(...runParams, filter.status) as TaskRow[]
    }
    if (filter?.runId) {
      return this.db
        .prepare(`SELECT ${TASK_COLUMN_LIST} FROM tasks WHERE run_id = ? ORDER BY created_at`)
        .all(filter.runId) as TaskRow[]
    }
    return this.db
      .prepare(`SELECT ${TASK_COLUMN_LIST} FROM tasks ORDER BY created_at`)
      .all() as TaskRow[]
  }

  // Use an indexed correlated lookup instead of materializing every retained Dispatch.
  listTasksWithDispatch(filter?: {
    status?: TaskStatus
    ready?: boolean
    runId?: string
  }): TaskWithDispatchRow[] {
    const whereClauses: string[] = []
    const params: Database.BindValue[] = []
    if (filter?.runId) {
      whereClauses.push('t.run_id = ?')
      params.push(filter.runId)
    }
    if (filter?.ready) {
      whereClauses.push("t.status = 'ready'")
    } else if (filter?.status) {
      whereClauses.push('t.status = ?')
      params.push(filter.status)
    }
    const where = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : ''
    const sql = `
    SELECT
      t.*,
      d.assignee_handle AS assignee_handle,
      d.id              AS dispatch_id,
      CASE WHEN rd.dispatch_id IS NULL THEN latest.status ELSE ${REMOTE_DISPATCH_STATUS} END AS failed_attempt_status,
      CASE WHEN rd.dispatch_id IS NULL THEN latest.last_failure ELSE ${REMOTE_DISPATCH_LAST_FAILURE} END AS last_failure
    FROM tasks t
    LEFT JOIN dispatch_contexts d ON d.rowid = (
      SELECT candidate.rowid
      FROM dispatch_contexts candidate
      WHERE candidate.task_id = t.id
        AND candidate.status IN ('pending', 'dispatched')
      ORDER BY candidate.rowid DESC
      LIMIT 1
    )
    -- A placement means the latest attempt is the server's; a reserved one still names the attempt before it.
    LEFT JOIN remote_placements placed ON placed.task_id = t.id
    LEFT JOIN remote_run_links rl ON rl.conversation_id = placed.conversation_id
    LEFT JOIN remote_dispatches rd ON rd.dispatch_id = placed.dispatch_id
      AND placed.state = 'accepted'
      AND ${REMOTE_DISPATCH_STATUS} IN ('failed', 'circuit_broken')
    LEFT JOIN dispatch_contexts latest ON placed.task_id IS NULL AND latest.rowid = (
      SELECT candidate.rowid
      FROM dispatch_contexts candidate
      WHERE candidate.task_id = t.id
      ORDER BY candidate.rowid DESC
      LIMIT 1
    ) AND latest.status IN ('failed', 'circuit_broken')
    ${where}
    ORDER BY t.created_at
  `
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the query selects every tasks column plus the four aliased attempt columns.
    return this.db.prepare(sql).all(...params) as TaskWithDispatchRow[]
  }

  // Promote children inside the completion transaction so ready work cannot be stranded.
  promoteReadyTasks(completedTaskId: string): void {
    return this.notifyCrewAfter('promoteReadyTasks', completedTaskId, () => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the tasks schema supplies the same TEXT id/deps columns as TaskRow.
      const candidates = this.db
        .prepare("SELECT id, deps FROM tasks WHERE status = 'pending'")
        .all() as Pick<TaskRow, 'id' | 'deps'>[]

      for (const task of candidates) {
        const deps: string[] = JSON.parse(task.deps)
        if (!deps.includes(completedTaskId)) {
          continue
        }

        const allDepsCompleted = deps.every((depId) => {
          const dep = this.getTask(depId)
          return dep?.status === 'completed'
        })
        if (allDepsCompleted) {
          transitionLifecycleWithDb(this.db, {
            entity: 'task',
            id: task.id,
            from: 'pending',
            to: 'ready'
          })
        }
      }
    })
  }

  /** Rewrites a Task's deps and its readiness, as createTask would compute it for them; edits are refused once a Task left pending/ready. */
  updateTaskDeps(id: string, deps: string[]): TaskRow | undefined {
    return this.notifyCrewAfter('updateTaskDeps', id, () => {
      const transaction = beginLifecycleWriteTransaction(this.db, UPDATE_TASK_DEPS_SAVEPOINT)
      try {
        const task = this.getTask(id)
        if (!task) {
          commitLifecycleWriteTransaction(this.db, transaction)
          return undefined
        }
        // Why: deps only drive the pending↔ready readiness; under a live Dispatch or a gate's blocked the edges are locked.
        if (task.status !== 'pending' && task.status !== 'ready') {
          throw new OrchestrationError(
            'task_not_startable',
            `Task ${id} is ${task.status}; deps can only be edited while pending or ready.`,
            { taskId: id }
          )
        }
        const dependencyStatuses = deps.map((depId) => {
          if (depId === id) {
            throw new Error(`Task ${id} cannot depend on itself`)
          }
          const dependency = this.getTask(depId)
          if (!dependency || dependency.run_id !== task.run_id) {
            throw new Error(`Dependency task ${depId} must belong to run ${task.run_id}`)
          }
          return dependency.status
        })
        this.db.prepare('UPDATE tasks SET deps = ? WHERE id = ?').run(JSON.stringify(deps), id)
        const ready = dependencyStatuses.every((status) => status === 'completed')
        const status = ready ? 'ready' : 'pending'
        if (task.status !== status) {
          transitionLifecycleWithDb(this.db, { entity: 'task', id, from: task.status, to: status })
        }
        const updatedTask = this.getTask(id)
        commitLifecycleWriteTransaction(this.db, transaction)
        return updatedTask
      } catch (error) {
        rollbackLifecycleWriteTransaction(this.db, transaction)
        throw error
      }
    })
  }

  countTasksByStatus(): TaskStatusCounts {
    return countTasksByStatus(this.orchestration)
  }

  countTasksWithStatus(status: TaskStatus): number {
    return countTasksWithStatus(this.orchestration, status)
  }

  listTaskIdsByStatus(status: TaskStatus): string[] {
    return listTaskIdsByStatus(this.orchestration, status)
  }
}
