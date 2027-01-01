import type { Project, ProjectHostSetup } from '#shared/project/project-types'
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

type ProjectCatalog = {
  projects: readonly ProjectRow[]
  projectHostSetups?: readonly Pick<ProjectHostSetup, 'projectId' | 'hostId' | 'repoId'>[]
}

/**
 * Moves tasks when a project's derived id changes (repo → git → GitHub identity, or two repos
 * folding into one project). Returns the same value when nothing moves; tasks with no successor stay.
 */
export function carryLocalTasksToSuccessorProjects(
  saved: unknown,
  previousCatalog: ProjectCatalog,
  nextCatalog: ProjectCatalog
): unknown {
  if (!isPlainRecord(saved)) {
    return saved
  }
  const nextIds = new Set(nextCatalog.projects.map((project) => project.id))
  let buckets = saved
  for (const previous of previousCatalog.projects) {
    if (nextIds.has(previous.id) || !Object.hasOwn(buckets, previous.id)) {
      continue
    }
    const successor = findSuccessor(previous, previousCatalog, nextCatalog)
    if (!successor) {
      continue
    }
    const { [previous.id]: moving, ...rest } = buckets
    const target = Object.hasOwn(rest, successor.id) ? rest[successor.id] : undefined
    if (target === undefined) {
      buckets = { ...rest, [successor.id]: moving }
    } else if (isLocalTaskBucket(target) && isLocalTaskBucket(moving)) {
      const merged = mergeLocalTaskBuckets(target, moving)
      buckets = merged ? { ...rest, [successor.id]: merged } : buckets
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
  previousCatalog: ProjectCatalog,
  nextCatalog: ProjectCatalog
): unknown {
  const previousIds = new Set(previousCatalog.projects.map((project) => project.id))
  const nextIds = new Set(nextCatalog.projects.map((project) => project.id))
  const removed = previousCatalog.projects.filter(
    ({ id, sourceRepoIds }) => !nextIds.has(id) && sourceRepoIds.includes(removedRepoId)
  )
  const renamed = previousCatalog.projects.filter((project) => !removed.includes(project))
  const created = {
    ...nextCatalog,
    projects: nextCatalog.projects.filter((project) => !previousIds.has(project.id))
  }
  // Tasks that could not join their successor stay saved under the old id.
  const gone = removed.filter((project) => !findSuccessor(project, previousCatalog, created))
  return dropLocalTasksOfProjects(
    carryLocalTasksToSuccessorProjects(
      carryLocalTasksToSuccessorProjects(
        saved,
        { ...previousCatalog, projects: renamed },
        nextCatalog
      ),
      { ...previousCatalog, projects: removed },
      created
    ),
    gone.map((project) => project.id)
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
  if (!Object.hasOwn(buckets, source.toProjectId)) {
    return { ...buckets, [source.toProjectId]: sourceBuckets[source.fromProjectId] }
  }
  const merged = mergeLocalTaskBuckets(
    readLocalTaskBucket(buckets, source.toProjectId),
    readLocalTaskBucket(sourceBuckets, source.fromProjectId)
  )
  if (!merged) {
    throw new Error('No local task ids are left for this project')
  }
  return { ...buckets, [source.toProjectId]: merged }
}

/** Appends `incoming` rows, giving a new id to those the target uses or once used. Null when ids run out. */
export function mergeLocalTaskBuckets(
  target: LocalTaskBucket,
  incoming: LocalTaskBucket
): LocalTaskBucket | null {
  const firstFreeId = nextLocalTaskId(target)
  let nextId = Math.max(firstFreeId, nextLocalTaskId(incoming))
  const appended: unknown[] = []
  for (const row of incoming.tasks) {
    const id = savedLocalTaskId(row)
    if (id === null || id >= firstFreeId || !isPlainRecord(row)) {
      appended.push(row)
      continue
    }
    if (!Number.isSafeInteger(nextId)) {
      return null
    }
    appended.push({ ...row, id: nextId++ })
  }
  return { ...target, tasks: [...target.tasks, ...appended], nextLocalTaskId: nextId }
}

function findSuccessor(
  previous: ProjectRow,
  previousCatalog: ProjectCatalog,
  nextCatalog: ProjectCatalog
): ProjectRow | null {
  const previousRepos = projectRepoKeys(previous, previousCatalog)
  let best: { project: ProjectRow; shared: number } | null = null
  for (const project of nextCatalog.projects) {
    const repos = previousRepos.onHosts
      ? projectRepoKeys(project, nextCatalog).keys
      : new Set(project.sourceRepoIds)
    const shared = [...repos].filter((key) => previousRepos.keys.has(key)).length
    if (shared > (best?.shared ?? 0)) {
      best = { project, shared }
    }
  }
  return best?.project ?? null
}

/** Repo ids repeat across hosts, so they only identify a repo with its host; rows without setups lack one. */
function projectRepoKeys(
  project: ProjectRow,
  { projectHostSetups = [] }: ProjectCatalog
): { onHosts: boolean; keys: ReadonlySet<string> } {
  const setups = projectHostSetups.filter((setup) => setup.projectId === project.id && setup.repoId)
  return setups.length > 0
    ? { onHosts: true, keys: new Set(setups.map(({ hostId, repoId }) => `${hostId}\0${repoId}`)) }
    : { onHosts: false, keys: new Set(project.sourceRepoIds) }
}
