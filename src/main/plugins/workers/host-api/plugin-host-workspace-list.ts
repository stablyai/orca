import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import type { PluginHostResult } from '../../../../shared/plugins/workers/plugin-host-api'
import {
  PLUGIN_PROJECT_LIST_LIMIT,
  PLUGIN_WORKSPACE_LIST_LIMIT,
  pluginWorkspaceId
} from '../../../../shared/plugins/workers/plugin-host-api-workspace-methods'
import { composeWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import {
  parseExecutionHostId,
  getRepoExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { isRepoHidden } from '../../../../shared/project/catalog/hidden-projects'
import type { PluginRuntimeRpc } from './plugin-host-runtime-call'
import type { PluginHostServices } from './plugin-host-method-bindings'
import type { PluginPairedRuntimeHosts } from './plugin-paired-runtime-hosts'
import { listPluginRuntimeWorkspaces } from './plugin-host-runtime-workspace-list'
import type { PluginWslHosts } from './plugin-wsl-hosts'
import { listPluginWslHostWorkspaces } from './plugin-wsl-host-workspace-list'
import {
  fitsPluginBounds,
  PLUGIN_WORKSPACE_LABEL_MAX,
  pluginRepoRow,
  projectPluginWorkspaceListing,
  type PluginWorkspaceRow
} from './plugin-workspace-listing-rows'

type WorkspaceList = PluginHostResult<'workspace.list'>
type WorkspaceStatus = NonNullable<WorkspaceList['workspaces'][number]['status']>

// The parts of each runtime answer `workspace.list` and `project.list` read; the rest is dropped.
const projectListAnswer = lazyZodSchema(() =>
  z.object({
    repos: z.array(
      // A malformed `hiddenAt` reads as shown, as Orca's sidebar reads it, not as a failed list.
      pluginRepoRow.extend({ path: z.string(), hiddenAt: z.number().optional().catch(undefined) })
    )
  })
)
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

/** `project.list`'s host: `local` for this machine, else its `ssh:` or `runtime:` host. */
function projectHostId(repo: {
  executionHostId?: string | null
  connectionId?: string | null
}): string {
  return getRepoExecutionHostId(repo)
}

/**
 * `workspace.list`: Git worktrees (and folder projects), then project-group folders, then running
 * WSL hosts and paired servers. With `includeStatus`, each of this Orca's own rows it
 * has a status for carries it. `statusSource` keys the shared status listing (the runtime RPC the
 * call came through).
 */
export async function listPluginWorkspaces(
  call: PluginRuntimeRpc,
  includeStatus: boolean,
  statusSource: PluginStatusListingOwner = call,
  remote: {
    hosts?: PluginWslHosts | null
    pairedRuntimes?: PluginPairedRuntimeHosts | null
    signal?: AbortSignal
  } = {}
): Promise<WorkspaceList> {
  const [listed, repos, folders, statuses, onWsl, paired] = await Promise.all([
    call('worktree.list', { limit: PLUGIN_WORKSPACE_LIST_LIMIT }),
    call('repo.list', {}),
    call('folderWorkspace.list', undefined),
    includeStatus ? workspaceStatuses(call, statusSource) : null,
    listPluginWslHostWorkspaces(remote.hosts, remote.signal),
    listPluginRuntimeWorkspaces(remote.pairedRuntimes, remote.signal)
  ])
  const own = projectPluginWorkspaceListing({ listed, repos, folders })
  const remoteHosts = [...onWsl.hosts, ...paired.hosts]
  const answeredWsl = new Set(onWsl.hosts.map(({ hostId }) => hostId))
  const skipped = [...onWsl.skipped, ...paired.skipped]
  // Keep the slot of a paired worktree already listed here, even when the list is full.
  const replacements = new Map(
    paired.hosts.flatMap(({ listing }) =>
      listing.worktreeRows.map(({ row }) => [row.id, row] as const)
    )
  )
  const placed = new Set<PluginWorkspaceRow>()
  const candidates: PluginWorkspaceRow[] = []
  function addLocal(row: PluginWorkspaceRow, rawId: string): void {
    if (row.hostId && answeredWsl.has(row.hostId)) {
      return
    }
    if (row.hostId && replacements.size > 0) {
      const host = parseExecutionHostId(row.hostId)
      const replacement = host && replacements.get(composeWorktreeHostIdentity(host.id, rawId))
      if (replacement) {
        if (!placed.has(replacement)) {
          placed.add(replacement)
          candidates.push(replacement)
        }
        return
      }
    }
    const status = statuses?.byId.get(row.id)
    candidates.push(status ? { ...row, status } : row)
  }
  for (const { row, rawId } of own.worktreeRows) {
    addLocal(row, rawId)
  }
  for (const folder of own.projectFolders) {
    addLocal(folder, folder.id)
  }
  const ownStatusMissing =
    statuses?.truncated &&
    candidates
      .slice(0, PLUGIN_WORKSPACE_LIST_LIMIT)
      .some((row) => fitsPluginBounds(row) && !placed.has(row) && !('status' in row))
  for (const { listing } of remoteHosts) {
    for (const { row } of listing.worktreeRows) {
      if (!placed.has(row)) {
        candidates.push(row)
      }
    }
    for (const folder of listing.projectFolders) {
      candidates.push(folder)
    }
  }
  const workspaces = candidates.slice(0, PLUGIN_WORKSPACE_LIST_LIMIT).filter(fitsPluginBounds)
  return {
    workspaces,
    truncated:
      own.worktreesTruncated ||
      remoteHosts.some(({ listing }) => listing.worktreesTruncated) ||
      workspaces.length < candidates.length,
    // Remote rows never carry a status, so only this Orca's rows count.
    ...(statuses
      ? {
          statusTruncated: ownStatusMissing === true
        }
      : {}),
    ...(skipped.length > 0 ? { skippedHosts: skipped } : {})
  }
}

/** `project.list`: the repositories and folders `repo.list` shows, which hides retired rows. */
export async function listPluginProjects(
  call: PluginRuntimeRpc
): Promise<PluginHostResult<'project.list'>> {
  const { repos } = projectListAnswer.parse(await call('repo.list', {}))
  const candidates = repos.slice(0, PLUGIN_PROJECT_LIST_LIMIT).map((repo) => ({
    id: repo.id,
    name: (repo.displayName ?? '').slice(0, PLUGIN_WORKSPACE_LABEL_MAX),
    kind: repo.kind === 'folder' ? ('folder' as const) : ('git' as const),
    hostId: projectHostId(repo),
    path: repo.path,
    hidden: isRepoHidden(repo)
  }))
  const projects = candidates.filter(
    (project) => project.id.length > 0 && fitsPluginBounds(project)
  )
  return {
    projects,
    truncated: repos.length > PLUGIN_PROJECT_LIST_LIMIT || projects.length < candidates.length
  }
}
