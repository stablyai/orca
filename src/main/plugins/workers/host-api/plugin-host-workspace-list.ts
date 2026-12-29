import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import type { PluginHostResult } from '../../../../shared/plugins/workers/plugin-host-api'
import {
  PLUGIN_PROJECT_LIST_LIMIT,
  PLUGIN_WORKSPACE_LIST_LIMIT,
  pluginWorkspaceId
} from '../../../../shared/plugins/workers/plugin-host-api-workspace-methods'
import type { PluginRuntimeRpc } from './plugin-host-runtime-call'
import type { PluginHostServices } from './plugin-host-method-bindings'
import type { PluginPairedRuntimeHosts } from './plugin-paired-runtime-hosts'
import { listPluginRuntimeProjects } from './plugin-host-runtime-project-list'
import {
  fitsPluginProjectBounds,
  projectPluginProjects,
  type PluginProjectRow
} from './plugin-project-listing'
import type { PluginWslHosts } from './plugin-wsl-hosts'
import { listPluginWslHostWorkspaces } from './plugin-wsl-host-workspace-list'
import { fitsPluginBounds, projectPluginWorkspaceListing } from './plugin-workspace-listing-rows'

type WorkspaceList = PluginHostResult<'workspace.list'>
type WorkspaceStatus = NonNullable<WorkspaceList['workspaces'][number]['status']>

// The parts of each runtime answer `workspace.list` reads; the rest is dropped.
const worktreePsAnswer = lazyZodSchema(() =>
  z.object({
    worktrees: z.array(
      z.object({
        worktreeId: z.string(),
        identity: z.object({ key: z.string() }).optional(),
        status: z.enum(['working', 'permission', 'done', 'active', 'inactive']),
        unread: z.boolean(),
        liveTerminalCount: z.number().int().nonnegative(),
        lastOutputAt: z.number().finite().nullable().optional(),
        lastActivityAt: z.number().finite().optional()
      })
    ),
    totalCount: z.number().optional(),
    truncated: z.boolean().optional()
  })
)

type WorkspaceStatuses = { byId: Map<string, WorkspaceStatus>; truncated: boolean }

/** Each workspace's status by the id `workspace.list` gives it. */
async function readWorkspaceStatuses(call: PluginRuntimeRpc): Promise<WorkspaceStatuses> {
  const { worktrees, totalCount, truncated } = worktreePsAnswer.parse(
    await call('worktree.ps', { limit: PLUGIN_WORKSPACE_LIST_LIMIT })
  )
  return {
    byId: new Map(
      worktrees.map((row) => [
        // Folder workspace rows carry their `folder:` key as worktreeId, as list rows do.
        pluginWorkspaceId({ id: row.worktreeId, identityKey: row.identity?.key }),
        {
          state: row.status,
          unread: row.unread,
          terminalCount: row.liveTerminalCount,
          lastActivityAt: row.lastOutputAt ?? row.lastActivityAt ?? null
        }
      ])
    ),
    truncated: truncated === true || (totalCount ?? worktrees.length) > worktrees.length
  }
}

export const PLUGIN_WORKSPACE_STATUS_TTL_MS = 1000
// Why shared: `worktree.ps` refreshes every terminal host, so plugins polling together share one
// listing in flight, however long it takes, and its answer for a second after it lands. Keyed by
// the runtime RPC it came from.
type StatusRead = { read: Promise<WorkspaceStatuses>; settledAt: number | null }
/** What the shared status listing is keyed by: the runtime RPC, or the services without one. */
export type PluginStatusListingOwner =
  | NonNullable<PluginHostServices['runtimeRpc']>
  | PluginHostServices
  | PluginRuntimeRpc
const statusReads = new WeakMap<PluginStatusListingOwner, StatusRead>()

function workspaceStatuses(
  call: PluginRuntimeRpc,
  source: PluginStatusListingOwner
): Promise<WorkspaceStatuses> {
  const cached = statusReads.get(source)
  if (
    cached &&
    (cached.settledAt === null || Date.now() - cached.settledAt < PLUGIN_WORKSPACE_STATUS_TTL_MS)
  ) {
    return cached.read
  }
  const entry: StatusRead = { read: readWorkspaceStatuses(call), settledAt: null }
  statusReads.set(source, entry)
  entry.read.then(
    () => {
      entry.settledAt = Date.now()
    },
    // A failed listing is not kept: the next call asks again.
    () => {
      if (statusReads.get(source) === entry) {
        statusReads.delete(source)
      }
    }
  )
  return entry.read
}

/**
 * `workspace.list`: Git worktrees (and folder projects), then project-group folders, then with
 * `wsl` the same of each running WSL host. With `includeStatus`, each of this Orca's own rows it
 * has a status for carries it. `statusSource` keys the shared status listing (the runtime RPC the
 * call came through).
 */
export async function listPluginWorkspaces(
  call: PluginRuntimeRpc,
  includeStatus: boolean,
  statusSource: PluginStatusListingOwner = call,
  wsl: { hosts?: PluginWslHosts | null; signal?: AbortSignal } = {}
): Promise<WorkspaceList> {
  const [listed, repos, folders, statuses, onWsl] = await Promise.all([
    call('worktree.list', { limit: PLUGIN_WORKSPACE_LIST_LIMIT }),
    call('repo.list', {}),
    call('folderWorkspace.list', undefined),
    includeStatus ? workspaceStatuses(call, statusSource) : null,
    listPluginWslHostWorkspaces(wsl.hosts, wsl.signal)
  ])
  // A host that answered is the authority on its workspaces; a leftover row here is not listed too.
  const answered = new Set(onWsl.hosts.map(({ hostId }) => hostId))
  const own = projectPluginWorkspaceListing({ listed, repos, folders })
  const ownRows = [...own.worktreeRows, ...own.projectFolders]
    .filter(({ hostId }) => hostId === null || !answered.has(hostId))
    .map((row) => {
      const status = statuses?.byId.get(row.id)
      return status ? { ...row, status } : row
    })
  const wslRows = onWsl.hosts.flatMap(({ listing }) => [
    ...listing.worktreeRows,
    ...listing.projectFolders
  ])
  const candidates = [...ownRows, ...wslRows]
  const workspaces = candidates.slice(0, PLUGIN_WORKSPACE_LIST_LIMIT).filter(fitsPluginBounds)
  return {
    workspaces,
    truncated:
      own.worktreesTruncated ||
      onWsl.hosts.some(({ listing }) => listing.worktreesTruncated) ||
      workspaces.length < candidates.length,
    // A WSL host's rows never carry a status, so only this Orca's rows count.
    ...(statuses
      ? {
          statusTruncated:
            statuses.truncated &&
            workspaces.some((row) => !answered.has(row.hostId ?? '') && !('status' in row))
        }
      : {}),
    ...(onWsl.skipped.length > 0 ? { skippedHosts: onWsl.skipped } : {})
  }
}

/** `project.list`: the repositories and folders `repo.list` shows, which hides retired rows. */
export async function listPluginProjects(
  call: PluginRuntimeRpc,
  remote: { pairedRuntimes?: PluginPairedRuntimeHosts | null; signal?: AbortSignal } = {}
): Promise<PluginHostResult<'project.list'>> {
  const [local, runtime] = await Promise.all([
    call('repo.list', {}).then(projectPluginProjects),
    listPluginRuntimeProjects(remote.pairedRuntimes, remote.signal)
  ])
  const runtimeByKey = new Map(
    runtime.hosts.flatMap(({ projects }) =>
      projects.map((project) => [`${project.hostId}\n${project.id}`, project] as const)
    )
  )
  const placed = new Set<PluginProjectRow>()
  const localRows = local.projects.map((project) => {
    const authoritative = runtimeByKey.get(`${project.hostId}\n${project.id}`)
    if (authoritative) {
      placed.add(authoritative)
      return authoritative
    }
    return project
  })
  const remoteRows = runtime.hosts.flatMap(({ projects }) =>
    projects.filter((project) => !placed.has(project))
  )
  const candidates = [...localRows, ...remoteRows].slice(0, PLUGIN_PROJECT_LIST_LIMIT)
  const projects = candidates.filter(fitsPluginProjectBounds)
  return {
    projects,
    truncated:
      local.truncated ||
      runtime.hostsTruncated ||
      runtime.hosts.some(({ truncated }) => truncated) ||
      localRows.length + remoteRows.length > candidates.length ||
      projects.length < candidates.length,
    ...(runtime.skipped.length > 0 ? { skippedHosts: runtime.skipped } : {})
  }
}
