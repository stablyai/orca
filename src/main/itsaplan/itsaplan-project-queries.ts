import type { ItsaplanProject, ItsaplanProjectMetadata } from '#shared/itsaplan/itsaplan-types'
import {
  advanceItsaplanConnectionGeneration,
  isCurrentItsaplanConnection,
  ItsaplanApiError,
  itsaplanRequest,
  requireItsaplanConnection,
  type ItsaplanConnection
} from './client'
import {
  mapItsaplanProjectMetadata,
  type ItsaplanRawColumn,
  type ItsaplanRawLabel,
  type ItsaplanRawMember,
  type ItsaplanRawProject
} from './itsaplan-issue-mapping'

const CACHE_TTL_MS = 60_000

type RawProjectListItem = ItsaplanRawProject & { archivedAt?: string | null }
type RawProjectBoard = {
  project: ItsaplanRawProject
  columns: ItsaplanRawColumn[]
  labels: ItsaplanRawLabel[]
  assignees: ItsaplanRawMember[]
}

// key: `${instanceId}::${projectRef}`, because two instances can share a project ref.
const metadataCache = new Map<string, { expiresAt: number; value: ItsaplanProjectMetadata }>()
let projectIndexCache: {
  instanceId: string
  expiresAt: number
  projects: ItsaplanProject[]
} | null = null

export function clearItsaplanProjectCaches(): void {
  // A connection read before this call can no longer read or fill the caches.
  advanceItsaplanConnectionGeneration()
  metadataCache.clear()
  projectIndexCache = null
}

function toProject(raw: ItsaplanRawProject): ItsaplanProject {
  return { id: raw.id, ref: raw.ref, key: raw.key, name: raw.name }
}

async function fetchProjects(
  query?: string,
  connection?: ItsaplanConnection
): Promise<ItsaplanProject[]> {
  const raw = await itsaplanRequest<RawProjectListItem[]>('/projects', {
    query: { q: query?.trim() || undefined },
    connection
  })
  return raw.filter((project) => !project.archivedAt).map(toProject)
}

export async function itsaplanListProjects(args?: { query?: string }): Promise<ItsaplanProject[]> {
  return fetchProjects(args?.query)
}

/** Issue payloads carry only projectId; metadata is addressed by ref. */
export async function resolveItsaplanProjectRef(
  projectId: number,
  knownRef: string | undefined,
  connection: ItsaplanConnection
): Promise<string> {
  if (
    knownRef &&
    (await itsaplanGetProjectMetadata({ projectRef: knownRef }, connection)).project.id ===
      projectId
  ) {
    return knownRef
  }
  const findProject = () =>
    projectIndexCache?.projects.find((candidate) => candidate.id === projectId)
  let project =
    isCurrentItsaplanConnection(connection) &&
    projectIndexCache?.instanceId === connection.instance.id &&
    projectIndexCache.expiresAt >= Date.now()
      ? findProject()
      : undefined
  if (!project) {
    // A miss may be a project created or joined since the index was cached, so refetch once.
    const projects = await fetchProjects(undefined, connection)
    if (isCurrentItsaplanConnection(connection)) {
      projectIndexCache = {
        instanceId: connection.instance.id,
        expiresAt: Date.now() + CACHE_TTL_MS,
        projects
      }
    }
    project = projects.find((candidate) => candidate.id === projectId)
  }
  if (!project) {
    throw new ItsaplanApiError('notFound')
  }
  return project.ref
}

export async function itsaplanGetProjectMetadata(
  args: { projectRef: string },
  pinned?: ItsaplanConnection
): Promise<ItsaplanProjectMetadata> {
  const connection = pinned ?? (await requireItsaplanConnection())
  const cacheKey = `${connection.instance.id}::${args.projectRef}`
  const cached = isCurrentItsaplanConnection(connection) ? metadataCache.get(cacheKey) : undefined
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value
  }
  const board = await itsaplanRequest<RawProjectBoard>(
    `/projects/${encodeURIComponent(args.projectRef)}`,
    { connection }
  )
  const value = mapItsaplanProjectMetadata(
    board.project,
    board.columns,
    board.labels,
    board.assignees
  )
  if (isCurrentItsaplanConnection(connection)) {
    metadataCache.set(cacheKey, { expiresAt: Date.now() + CACHE_TTL_MS, value })
  }
  return value
}
