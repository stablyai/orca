import type Database from '../../../../sqlite/sync-database'
import type { LifecycleTransitionParams } from '../lifecycle-transition'
import type { TaskRow, TaskStatus } from '../orchestration-records'
import { orchestrationDbOfConnection } from '../orchestration-db-connections'
import { escalateDependencyFailure } from './dependency-failure-escalation'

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

function readRows<Row>(db: Database.Database, sql: string, param: string): Row[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each caller names the columns its SQL selects.
  return db.prepare(sql).all(param) as Row[]
}

function readTasks(db: Database.Database, sql: string, param: string): TaskFacts[] {
  return readRows<TaskFacts>(db, sql, param)
}

const TASK_SQL = `SELECT id, status, deps, result FROM tasks WHERE id = ?`

// Dependencies never cross Runs (createTask enforces it), so one Run's edges are the whole graph.
const RUN_EDGES_SQL = `SELECT t.id, dep.value AS dep
  FROM tasks t, json_each(t.deps) dep
  WHERE t.run_id = (SELECT run_id FROM tasks WHERE id = ?)`

const DEPENDENCIES_SQL = `SELECT DISTINCT t.id, t.status, t.deps, t.result
  FROM json_each(?) dep
  JOIN tasks t ON t.id = dep.value`

// Cascade writes are already covered by the outer sync, so their own transitions skip it.
const syncing = new WeakSet<Database.Database>()

/** Moves one Task to match its dependencies' failures; reads it fresh, so it is safe to repeat.
 *  Returns true when it newly blocked the Task. */
function syncTaskWithDependencies(
  db: Database.Database,
  taskId: string,
  transition: TaskTransition
): boolean {
  const task = readTasks(db, TASK_SQL, taskId)[0]
  if (!task || (task.status !== 'pending' && task.status !== 'blocked')) {
    return false
  }
  const blocked = task.status === 'blocked' ? parseDependencyFailedResult(task.result) : null
  if (task.status === 'blocked' && !blocked) {
    return false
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
      return true
    }
    return false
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
    return false
  }
  const to: TaskStatus = deps.every((dep) => dep.status === 'completed') ? 'ready' : 'pending'
  transition(db, {
    entity: 'task',
    id: task.id,
    from: 'blocked',
    to,
    projection: { result: blocked.previousResult }
  })
  return false
}

/** Every Task downstream of `taskId`, each after all of its own dependencies in that set. */
function downstreamInDependencyOrder(db: Database.Database, taskId: string): string[] {
  const dependents = new Map<string, Set<string>>()
  const deps = new Map<string, Set<string>>()
  for (const edge of readRows<{ id: string; dep: string }>(db, RUN_EDGES_SQL, taskId)) {
    dependents.set(edge.dep, (dependents.get(edge.dep) ?? new Set()).add(edge.id))
    deps.set(edge.id, (deps.get(edge.id) ?? new Set()).add(edge.dep))
  }
  const downstream = new Set<string>()
  const queue = [taskId]
  for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
    for (const dependent of dependents.get(next) ?? []) {
      if (!downstream.has(dependent)) {
        downstream.add(dependent)
        queue.push(dependent)
      }
    }
  }
  const waitingOn = new Map<string, number>()
  for (const id of downstream) {
    waitingOn.set(id, [...(deps.get(id) ?? [])].filter((dep) => downstream.has(dep)).length)
  }
  const ordered = [...downstream].filter((id) => waitingOn.get(id) === 0)
  for (let index = 0; index < ordered.length; index++) {
    for (const dependent of dependents.get(ordered[index]) ?? []) {
      const remaining = (waitingOn.get(dependent) ?? 0) - 1
      waitingOn.set(dependent, remaining)
      if (remaining === 0) {
        ordered.push(dependent)
      }
    }
  }
  // A dependency cycle cannot be ordered; sync what remains as found.
  const placed = new Set(ordered)
  ordered.push(...[...downstream].filter((id) => !placed.has(id)))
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
  const newlyBlocked: string[] = []
  try {
    for (const id of downstreamInDependencyOrder(db, taskId)) {
      if (syncTaskWithDependencies(db, id, transition)) {
        newlyBlocked.push(id)
      }
    }
  } finally {
    syncing.delete(db)
  }
  const owner =
    to === 'failed' && newlyBlocked.length > 0 ? orchestrationDbOfConnection(db) : undefined
  if (owner) {
    escalateDependencyFailure(owner, taskId, newlyBlocked)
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
