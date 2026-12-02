import type Database from '../../../../sqlite/sync-database'
import type { LifecycleTransitionParams } from '../lifecycle-transition'
import type { TaskRow, TaskStatus } from '../orchestration-records'

type TaskTransition = (
  db: Database.Database,
  params: LifecycleTransitionParams
) => { changed: boolean }

type DependencyFailedResult = {
  reason: 'dependency_failed'
  /** A failed Task this one waits behind, so a coordinator knows what to retry. */
  dependency: string
  /** Restored when no dependency is failed any more. */
  previousResult: string | null
}

type TaskFacts = Pick<TaskRow, 'id' | 'status' | 'deps' | 'result'>

function parseDependencyFailedResult(result: string | null): DependencyFailedResult | null {
  if (!result) {
    return null
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(result)
  } catch {
    // Coordinator-written results are free text.
    return null
  }
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    !('reason' in parsed) ||
    parsed.reason !== 'dependency_failed' ||
    !('dependency' in parsed) ||
    typeof parsed.dependency !== 'string'
  ) {
    return null
  }
  const previous = 'previousResult' in parsed ? parsed.previousResult : null
  return {
    reason: 'dependency_failed',
    dependency: parsed.dependency,
    previousResult: typeof previous === 'string' ? previous : null
  }
}

/** The failed Task a dependency is, or waits behind; null when it can still complete. */
function failureRoot(task: TaskFacts): string | null {
  if (task.status === 'failed') {
    return task.id
  }
  return task.status === 'blocked'
    ? (parseDependencyFailedResult(task.result)?.dependency ?? null)
    : null
}

function readTasks(db: Database.Database, sql: string, param: string): TaskFacts[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: callers select these TEXT columns from tasks.
  return db.prepare(sql).all(param) as TaskFacts[]
}

const TASK_SQL = `SELECT id, status, deps, result FROM tasks WHERE id = ?`

const DEPENDENT_IDS_SQL = `SELECT DISTINCT t.id, t.status, t.deps, t.result
  FROM tasks t, json_each(t.deps) dep
  WHERE dep.value = ?`

const DEPENDENCIES_SQL = `SELECT DISTINCT t.id, t.status, t.deps, t.result
  FROM json_each(?) dep
  JOIN tasks t ON t.id = dep.value`

// Cascade writes are already covered by the outer sync, so their own transitions skip it.
const syncing = new WeakSet<Database.Database>()

/** Moves one Task to match its dependencies' failures; reads it fresh, so it is safe to repeat. */
function syncTaskWithDependencies(
  db: Database.Database,
  taskId: string,
  transition: TaskTransition
): void {
  const task = readTasks(db, TASK_SQL, taskId)[0]
  if (!task || (task.status !== 'pending' && task.status !== 'blocked')) {
    return
  }
  const blocked = task.status === 'blocked' ? parseDependencyFailedResult(task.result) : null
  if (task.status === 'blocked' && !blocked) {
    return
  }
  const deps = readTasks(db, DEPENDENCIES_SQL, task.deps)
  const root = deps.map(failureRoot).find((id): id is string => id !== null) ?? null
  if (!blocked) {
    if (root) {
      const result: DependencyFailedResult = {
        reason: 'dependency_failed',
        dependency: root,
        previousResult: task.result
      }
      transition(db, {
        entity: 'task',
        id: task.id,
        from: 'pending',
        to: 'blocked',
        projection: { result: JSON.stringify(result) }
      })
    }
    return
  }
  if (root) {
    if (root !== blocked.dependency) {
      transition(db, {
        entity: 'task',
        id: task.id,
        from: 'blocked',
        to: 'blocked',
        projection: { result: JSON.stringify({ ...blocked, dependency: root }) }
      })
    }
    return
  }
  const to: TaskStatus = deps.every((dep) => dep.status === 'completed') ? 'ready' : 'pending'
  transition(db, {
    entity: 'task',
    id: task.id,
    from: 'blocked',
    to,
    projection: { result: blocked.previousResult }
  })
}

/** Every Task downstream of `taskId`, each after all of its own dependencies in that set. */
function downstreamInDependencyOrder(db: Database.Database, taskId: string): string[] {
  const deps = new Map<string, string[]>()
  const queue = [taskId]
  while (queue.length > 0) {
    for (const dependent of readTasks(db, DEPENDENT_IDS_SQL, queue.shift() ?? '')) {
      if (!deps.has(dependent.id)) {
        deps.set(
          dependent.id,
          readTasks(db, DEPENDENCIES_SQL, dependent.deps).map((d) => d.id)
        )
        queue.push(dependent.id)
      }
    }
  }
  const ordered: string[] = []
  const placed = new Set<string>()
  while (ordered.length < deps.size) {
    const before = ordered.length
    for (const [id, own] of deps) {
      if (!placed.has(id) && own.every((dep) => placed.has(dep) || !deps.has(dep))) {
        ordered.push(id)
        placed.add(id)
      }
    }
    if (ordered.length === before) {
      // A dependency cycle cannot be ordered; sync what remains as found.
      for (const id of deps.keys()) {
        if (!placed.has(id)) {
          ordered.push(id)
          placed.add(id)
        }
      }
    }
  }
  return ordered
}

/**
 * A pending Task can never become ready behind a failed one. When a Task fails, recovers, or
 * leaves `blocked`, its downstream Tasks are blocked with the cause, given the current cause, or
 * released to wait on their dependencies normally again.
 */
export function syncDependentsWithTaskFailure(
  db: Database.Database,
  taskId: string,
  from: string,
  to: string,
  transition: TaskTransition
): void {
  if (from === to || syncing.has(db)) {
    return
  }
  if (to !== 'failed' && from !== 'failed' && from !== 'blocked') {
    return
  }
  syncing.add(db)
  try {
    for (const id of downstreamInDependencyOrder(db, taskId)) {
      syncTaskWithDependencies(db, id, transition)
    }
  } finally {
    syncing.delete(db)
  }
}

/** A Task created behind a failed dependency starts blocked rather than pending forever. */
export function blockNewTaskBehindFailedDependency(
  db: Database.Database,
  taskId: string,
  transition: TaskTransition
): void {
  const owner = !syncing.has(db)
  syncing.add(db)
  try {
    syncTaskWithDependencies(db, taskId, transition)
  } finally {
    if (owner) {
      syncing.delete(db)
    }
  }
}
