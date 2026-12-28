import type { Project } from '#shared/project/project-types'
import { isPlainRecord } from '#shared/validation/plain-record'
import {
  isLocalTaskBucket,
  nextLocalTaskId,
  savedLocalTaskId,
  type LocalTaskBucket
} from './local-task-buckets'

type ProjectRow = Pick<Project, 'id' | 'sourceRepoIds'>

/**
 * Moves tasks when a project's derived id changes (repo → git → GitHub identity, or two repos
 * folding into one project). Returns the same value when nothing moves; tasks with no successor stay.
 */
export function carryLocalTasksToSuccessorProjects(
  saved: unknown,
  previousProjects: readonly ProjectRow[],
  nextProjects: readonly ProjectRow[]
): unknown {
  if (!isPlainRecord(saved)) {
    return saved
  }
  const nextIds = new Set(nextProjects.map((project) => project.id))
  let buckets = saved
  for (const previous of previousProjects) {
    if (nextIds.has(previous.id) || !Object.hasOwn(buckets, previous.id)) {
      continue
    }
    const successor = findSuccessor(previous, nextProjects)
    if (!successor) {
      continue
    }
    const { [previous.id]: moving, ...rest } = buckets
    const target = Object.hasOwn(rest, successor.id) ? rest[successor.id] : undefined
    if (target === undefined) {
      buckets = { ...rest, [successor.id]: moving }
    } else if (isLocalTaskBucket(target) && isLocalTaskBucket(moving)) {
      buckets = { ...rest, [successor.id]: mergeLocalTaskBuckets(target, moving) }
    }
  }
  return buckets
}

/** Drops tasks of the named projects; call only for a removal the user asked for. */
export function dropLocalTasksOfProjects(saved: unknown, projectIds: Iterable<string>): unknown {
  if (!isPlainRecord(saved)) {
    return saved
  }
  const dropped = [...projectIds].filter((projectId) => Object.hasOwn(saved, projectId))
  if (dropped.length === 0) {
    return saved
  }
  const kept = { ...saved }
  for (const projectId of dropped) {
    delete kept[projectId]
  }
  return kept
}

/** Adds one profile's project tasks to another profile's saved tasks, leaving unreadable ones alone. */
export function copyLocalTasksToProject(
  saved: unknown,
  source: { saved: unknown; fromProjectId: string; toProjectId: string }
): unknown {
  const buckets = saved ?? {}
  if (!isPlainRecord(source.saved) || !isPlainRecord(buckets)) {
    return saved
  }
  const incoming = Object.hasOwn(source.saved, source.fromProjectId)
    ? source.saved[source.fromProjectId]
    : undefined
  const target = Object.hasOwn(buckets, source.toProjectId)
    ? buckets[source.toProjectId]
    : undefined
  if (!isLocalTaskBucket(incoming) || (target !== undefined && !isLocalTaskBucket(target))) {
    return saved
  }
  return {
    ...buckets,
    [source.toProjectId]: target ? mergeLocalTaskBuckets(target, incoming) : incoming
  }
}

/** Appends `incoming` rows, giving a new id only to those the target already uses. */
export function mergeLocalTaskBuckets(
  target: LocalTaskBucket,
  incoming: LocalTaskBucket
): LocalTaskBucket {
  const taken = new Set(target.tasks.map(savedLocalTaskId))
  let nextId = Math.max(nextLocalTaskId(target), nextLocalTaskId(incoming))
  const appended = incoming.tasks.map((row) => {
    const id = savedLocalTaskId(row)
    return id !== null && taken.has(id) && isPlainRecord(row) ? { ...row, id: nextId++ } : row
  })
  return { ...target, tasks: [...target.tasks, ...appended], nextLocalTaskId: nextId }
}

function findSuccessor(
  previous: ProjectRow,
  nextProjects: readonly ProjectRow[]
): ProjectRow | null {
  const repoIds = new Set(previous.sourceRepoIds)
  let best: { project: ProjectRow; shared: number } | null = null
  for (const project of nextProjects) {
    const shared = project.sourceRepoIds.filter((repoId) => repoIds.has(repoId)).length
    if (shared > (best?.shared ?? 0)) {
      best = { project, shared }
    }
  }
  return best?.project ?? null
}
