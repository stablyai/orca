import type Database from '../../../../sqlite/sync-database'
import type { LifecycleTransitionParams } from '../lifecycle-transition'
import type { TaskRow, TaskStatus } from '../orchestration-records'

type TaskTransition = (
  db: Database.Database,
  params: LifecycleTransitionParams
) => { changed: boolean }

type DependencyFailedResult = {
  reason: 'dependency_failed'
  /** The failed Task at the root of the chain, so a coordinator knows what to retry. */
  dependency: string
  /** Restored when the dependency recovers. */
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

const DEPENDENTS_SQL = `SELECT t.id, t.status, t.deps, t.result
  FROM tasks t, json_each(t.deps) dep
  WHERE dep.value = ?`

const DEPENDENCIES_SQL = `SELECT t.id, t.status, t.deps, t.result
  FROM json_each(?) dep
  JOIN tasks t ON t.id = dep.value`

function blockPendingTask(
  db: Database.Database,
  task: Pick<TaskRow, 'id' | 'result'>,
  rootTaskId: string,
  transition: TaskTransition
): void {
  const blocked: DependencyFailedResult = {
    reason: 'dependency_failed',
    dependency: rootTaskId,
    previousResult: task.result
  }
  transition(db, {
    entity: 'task',
    id: task.id,
    from: 'pending',
    to: 'blocked',
    projection: { result: JSON.stringify(blocked) }
  })
  blockPendingDependents(db, task.id, rootTaskId, transition)
}

function blockPendingDependents(
  db: Database.Database,
  taskId: string,
  rootTaskId: string,
  transition: TaskTransition
): void {
  for (const dependent of readTasks(db, DEPENDENTS_SQL, taskId)) {
    if (dependent.status === 'pending') {
      blockPendingTask(db, dependent, rootTaskId, transition)
    }
  }
}

function releaseBlockedDependents(
  db: Database.Database,
  taskId: string,
  transition: TaskTransition
): void {
  for (const dependent of readTasks(db, DEPENDENTS_SQL, taskId)) {
    const blocked =
      dependent.status === 'blocked' ? parseDependencyFailedResult(dependent.result) : null
    if (!blocked) {
      continue
    }
    const deps = readTasks(db, DEPENDENCIES_SQL, dependent.deps)
    if (deps.some((dep) => failureRoot(dep) !== null)) {
      continue
    }
    const to: TaskStatus = deps.every((dep) => dep.status === 'completed') ? 'ready' : 'pending'
    transition(db, {
      entity: 'task',
      id: dependent.id,
      from: 'blocked',
      to,
      projection: { result: blocked.previousResult }
    })
    releaseBlockedDependents(db, dependent.id, transition)
  }
}

/**
 * A pending Task can never become ready behind a failed one, so a failure blocks its pending
 * dependents with the cause, and a retried or corrected Task lets them wait on it normally again.
 */
export function syncDependentsWithTaskFailure(
  db: Database.Database,
  taskId: string,
  from: string,
  to: string,
  transition: TaskTransition
): void {
  if (from === to) {
    return
  }
  if (to === 'failed') {
    blockPendingDependents(db, taskId, taskId, transition)
  } else if (from === 'failed') {
    releaseBlockedDependents(db, taskId, transition)
  }
}

/** A Task created behind a failed dependency starts blocked rather than pending forever. */
export function blockNewTaskBehindFailedDependency(
  db: Database.Database,
  taskId: string,
  deps: string,
  transition: TaskTransition
): void {
  for (const dependency of readTasks(db, DEPENDENCIES_SQL, deps)) {
    const root = failureRoot(dependency)
    if (root) {
      blockPendingTask(db, { id: taskId, result: null }, root, transition)
      return
    }
  }
}
