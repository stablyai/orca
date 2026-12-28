import type { Project } from '#shared/project/project-types'
import { isPlainRecord } from '#shared/validation/plain-record'
import {
  isLocalTaskBucket,
  nextLocalTaskId,
  readLocalTaskBucket,
  readLocalTaskBuckets,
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

/**
 * For a repo removal the user asked for: the tasks of a project that goes with it go too. They follow
 * only into a project the removal created, never onto the board of one that was already there.
 */
export function removeLocalTasksOfRepoProjects(
  saved: unknown,
  removedRepoId: string,
  previousProjects: readonly ProjectRow[],
  nextProjects: readonly ProjectRow[]
): unknown {
  const previousIds = new Set(previousProjects.map((project) => project.id))
  const nextIds = new Set(nextProjects.map((project) => project.id))
  const removed = previousProjects.filter(
    ({ id, sourceRepoIds }) => !nextIds.has(id) && sourceRepoIds.includes(removedRepoId)
  )
  const renamed = previousProjects.filter((project) => !removed.includes(project))
  const created = nextProjects.filter((project) => !previousIds.has(project.id))
  return dropLocalTasksOfProjects(
    carryLocalTasksToSuccessorProjects(
      carryLocalTasksToSuccessorProjects(saved, renamed, nextProjects),
      removed,
      created
    ),
    removed.map((project) => project.id)
  )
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

/** Adds one profile's project tasks to another's. Throws rather than let a move drop tasks it could not add. */
export function copyLocalTasksToProject(
  saved: unknown,
  source: { saved: unknown; fromProjectId: string; toProjectId: string }
): unknown {
  const sourceBuckets = readLocalTaskBuckets(source.saved)
  if (!Object.hasOwn(sourceBuckets, source.fromProjectId)) {
    return saved
  }
  const buckets = readLocalTaskBuckets(saved)
  return {
    ...buckets,
    [source.toProjectId]: Object.hasOwn(buckets, source.toProjectId)
      ? mergeLocalTaskBuckets(
          readLocalTaskBucket(buckets, source.toProjectId),
          readLocalTaskBucket(sourceBuckets, source.fromProjectId)
        )
      : sourceBuckets[source.fromProjectId]
  }
}

/** Appends `incoming` rows, giving a new id to those the target uses or once used. */
export function mergeLocalTaskBuckets(
  target: LocalTaskBucket,
  incoming: LocalTaskBucket
): LocalTaskBucket {
  const firstFreeId = nextLocalTaskId(target)
  let nextId = Math.max(firstFreeId, nextLocalTaskId(incoming))
  const appended = incoming.tasks.map((row) => {
    const id = savedLocalTaskId(row)
    return id !== null && id < firstFreeId && isPlainRecord(row) ? { ...row, id: nextId++ } : row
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
