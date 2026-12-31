import type { AppState, AppStoreGet, AppStoreSet } from '../types'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '#shared/project/groups/project-group-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId,
  getRepoExecutionHostId
} from '#shared/execution-host/execution-host'
import { folderWorkspaceKey, parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { hostWorktreeTarget } from '#shared/worktree/host-qualified-identity'
import { listOwnProjectGroups } from '#shared/folder-workspaces/folder-project-group-lookup'
import { getFolderWorkspaceHostId } from '#shared/folder-workspaces/folder-workspace-host-id'
import { catalogOwnsHost } from '../project-groups/project-group-owner-routing'
import { callRuntimeRpc } from '../../runtime/rpc/calls/runtime-rpc-call'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  FolderWorkspaceUpdateCoordinatorInstance,
  FolderWorkspaceUpdateField,
  FolderWorkspaceUpdateTicket
} from './folder-workspace-update-coordinator'
import {
  folderWorkspaceUpdateInvalidatesPathStatus,
  mergeFolderWorkspaceUpdateResponse
} from './folder-workspace-routing'
import { getRuntimeTargetHostId } from '../../runtime/rpc/targets/runtime-client-target'
import { adoptFromEndpoint } from '../host-catalog/endpoint-catalog-adoption'
import {
  mergeByIdentity,
  unchangedMergeSource
} from '../../lib/catalog-reconciliation/catalog-identity'
import { preserveLocalSharedUnread } from '../slices/workspace-attention/shared-workspace-unread'

export type FetchedFolderWorkspaceCatalog = {
  folderWorkspaces: FolderWorkspace[]
  hostId: ExecutionHostId
}

type FolderWorkspaceHostIndex = ReadonlyMap<string, ExecutionHostId | null>

function createFolderWorkspaceHostIndex(
  projectGroups: readonly ProjectGroup[]
): FolderWorkspaceHostIndex {
  const hostByGroupId = new Map<string, ExecutionHostId | null>()
  for (const group of projectGroups) {
    const hostId = getRepoExecutionHostId(group)
    if (!hostByGroupId.has(group.id)) {
      hostByGroupId.set(group.id, hostId)
      continue
    }
    const existingHostId = hostByGroupId.get(group.id)
    if (existingHostId !== null && existingHostId !== hostId) {
      // Multiple copies of a group on different hosts are intentionally local/ambiguous.
      hostByGroupId.set(group.id, null)
    }
  }
  return hostByGroupId
}

function getFolderWorkspaceHostIdFromIndex(
  workspace: FolderWorkspace,
  hostByGroupId: FolderWorkspaceHostIndex
): ExecutionHostId {
  return hostByGroupId.get(workspace.projectGroupId) ?? LOCAL_EXECUTION_HOST_ID
}

function createFolderWorkspaceHostResolver(
  projectGroups: readonly ProjectGroup[]
): (workspace: FolderWorkspace) => ExecutionHostId {
  let hostByGroupId: FolderWorkspaceHostIndex | undefined
  return (workspace) => {
    const explicitHostId = parseExecutionHostId(workspace.executionHostId)?.id
    if (explicitHostId) {
      return explicitHostId
    }
    if (workspace.connectionId) {
      return toSshExecutionHostId(workspace.connectionId)
    }
    hostByGroupId ??= createFolderWorkspaceHostIndex(projectGroups)
    return getFolderWorkspaceHostIdFromIndex(workspace, hostByGroupId)
  }
}

/** The host of a row this app lists itself. Its groups alone may name it: a paired computer set up from
 *  a copy of this app's data has a group with the same id. */
export function createLocalFolderWorkspaceHostResolver(
  projectGroups: readonly ProjectGroup[]
): (workspace: FolderWorkspace) => ExecutionHostId {
  return createFolderWorkspaceHostResolver(listOwnProjectGroups(projectGroups))
}

function getFolderWorkspaceHostIdentity(
  workspace: FolderWorkspace,
  resolveHostId: (workspace: FolderWorkspace) => ExecutionHostId
): string {
  return JSON.stringify([resolveHostId(workspace), workspace.id])
}

export function getFolderWorkspaceUpdateIdentity(
  hostId: ExecutionHostId,
  folderWorkspaceId: string
): string {
  return `${hostId}\0${folderWorkspaceId}`
}

function mergeFetchedFolderWorkspacesForHost({
  previous,
  fetched,
  projectGroups,
  hostId
}: {
  previous: readonly FolderWorkspace[]
  fetched: FolderWorkspace[]
  projectGroups: readonly ProjectGroup[]
  hostId: string
}): {
  folderWorkspaces: readonly FolderWorkspace[]
  removedFolderWorkspaces: readonly FolderWorkspace[]
} {
  const resolveHostId = createFolderWorkspaceHostResolver(projectGroups)
  const fetchedIdentities = new Set(
    fetched.map((workspace) => getFolderWorkspaceHostIdentity(workspace, resolveHostId))
  )
  const preserved: FolderWorkspace[] = []
  const removedFolderWorkspaces: FolderWorkspace[] = []
  for (const workspace of previous) {
    const existingHostId = resolveHostId(workspace)
    if (
      !catalogOwnsHost(hostId, existingHostId) ||
      fetchedIdentities.has(getFolderWorkspaceHostIdentity(workspace, resolveHostId))
    ) {
      preserved.push(workspace)
    } else {
      removedFolderWorkspaces.push(workspace)
    }
  }
  const incoming = preserveLocalSharedUnread(
    hostId,
    fetched,
    preserved,
    (w) => resolveHostId(w) === hostId
  )
  return {
    folderWorkspaces: unchangedMergeSource(
      previous,
      preserved,
      mergeByIdentity(preserved, incoming, (w) => getFolderWorkspaceHostIdentity(w, resolveHostId))
    ),
    removedFolderWorkspaces
  }
}

export function mergeCreatedFolderWorkspace(
  created: FolderWorkspace,
  current: readonly FolderWorkspace[],
  projectGroups: readonly ProjectGroup[]
): readonly FolderWorkspace[] {
  const resolveHostId = createFolderWorkspaceHostResolver(projectGroups)
  return mergeByIdentity([created], current, (workspace) =>
    getFolderWorkspaceHostIdentity(workspace, resolveHostId)
  )
}

export function getFolderWorkspaceCatalogReplacementIdentities(
  catalog: FetchedFolderWorkspaceCatalog,
  currentFolderWorkspaces: readonly FolderWorkspace[],
  projectGroups: readonly ProjectGroup[]
): Set<string> {
  const resolveHostId = createFolderWorkspaceHostResolver(projectGroups)
  const replacedIdentities = new Set(
    catalog.folderWorkspaces.map((workspace) =>
      getFolderWorkspaceUpdateIdentity(resolveHostId(workspace), workspace.id)
    )
  )
  for (const workspace of currentFolderWorkspaces) {
    const hostId = resolveHostId(workspace)
    if (catalogOwnsHost(catalog.hostId, hostId)) {
      replacedIdentities.add(getFolderWorkspaceUpdateIdentity(hostId, workspace.id))
    }
  }
  return replacedIdentities
}

/**
 * Drops a restored owner once its own host settles it. Folder ids can repeat across hosts, so a
 * copy on another host proves nothing; only the owner's copy or the owner's hydrated catalog does.
 */
export function clearRestoredFolderWorkspaceSessionOwners(
  owners: AppState['restoredRuntimeHostIdByWorkspaceSessionKey'] | undefined,
  state: Pick<AppState, 'folderWorkspaces' | 'projectGroups'>,
  settled: {
    hydratedHostIds: ReadonlySet<ExecutionHostId>
    /** Runtime hosts the environment list named; null when it didn't answer. */
    listedRuntimeHostIds: ReadonlySet<ExecutionHostId> | null
  }
): AppState['restoredRuntimeHostIdByWorkspaceSessionKey'] {
  const next: AppState['restoredRuntimeHostIdByWorkspaceSessionKey'] = {}
  const resolveHostId = createFolderWorkspaceHostResolver(state.projectGroups)
  for (const [key, hostId] of Object.entries(owners ?? {})) {
    const scope = parseWorkspaceKey(key)
    if (scope?.type !== 'folder') {
      next[key] = hostId
      continue
    }
    const ownCopy = state.folderWorkspaces.find(
      (entry) => entry.id === scope.folderWorkspaceId && resolveHostId(entry) === hostId
    )
    if (ownCopy) {
      const owns = (g: ProjectGroup): boolean =>
        g.id === ownCopy.projectGroupId &&
        (parseExecutionHostId(hostId)?.kind !== 'runtime' || getRepoExecutionHostId(g) === hostId)
      if (!state.projectGroups.some(owns)) {
        // Why: ownership resolves via the project group; if that catalog is still missing, keep the restored host owner so a session write doesn't move runtime tabs local.
        next[key] = hostId
      }
      continue
    }
    const ownerSettled =
      [...settled.hydratedHostIds].some((hydrated) => catalogOwnsHost(hydrated, hostId)) ||
      (settled.listedRuntimeHostIds !== null &&
        parseExecutionHostId(hostId)?.kind === 'runtime' &&
        !settled.listedRuntimeHostIds.has(hostId))
    if (!ownerSettled) {
      next[key] = hostId
    }
  }
  return next
}

export async function fetchFolderWorkspaceCatalogForTarget(
  target: RuntimeClientTarget,
  projectGroups: readonly ProjectGroup[]
): Promise<FetchedFolderWorkspaceCatalog> {
  const fetchedFolderWorkspaces =
    target.kind === 'local'
      ? await window.api.folderWorkspaces.list()
      : (
          await callRuntimeRpc(target, 'folderWorkspace.list', undefined, {
            timeoutMs: 15_000,
            reuseRecentCompatibilityFailure: true
          })
        ).folderWorkspaces
  const resolveOwnHostId = createLocalFolderWorkspaceHostResolver(projectGroups)
  const ownedFolderWorkspaces = fetchedFolderWorkspaces.map((row) =>
    adoptFromEndpoint(target, { kind: 'folderWorkspace', row, resolveOwnHostId })
  )
  return {
    folderWorkspaces: ownedFolderWorkspaces,
    hostId: getRuntimeTargetHostId(target)
  }
}

export function mergeFetchedFolderWorkspaceCatalog(
  catalog: FetchedFolderWorkspaceCatalog,
  currentFolderWorkspaces: readonly FolderWorkspace[],
  projectGroups: readonly ProjectGroup[]
): {
  folderWorkspaces: readonly FolderWorkspace[]
  removedFolderWorkspaces: readonly FolderWorkspace[]
  hostId: ExecutionHostId
} {
  return {
    ...mergeFetchedFolderWorkspacesForHost({
      previous: currentFolderWorkspaces,
      fetched: catalog.folderWorkspaces,
      projectGroups,
      hostId: catalog.hostId
    }),
    hostId: catalog.hostId
  }
}

export async function reconcileFailedFolderWorkspaceUpdate(args: {
  target: RuntimeClientTarget
  folderWorkspaceId: string
  updateIdentity: string
  ownerHostId: ExecutionHostId
  ticket: FolderWorkspaceUpdateTicket<FolderWorkspaceUpdateField>
  coordinator: FolderWorkspaceUpdateCoordinatorInstance
  set: AppStoreSet
  get: AppStoreGet
}): Promise<void> {
  try {
    const catalog = await fetchFolderWorkspaceCatalogForTarget(
      args.target,
      args.get().projectGroups
    )
    const latestFields = args.coordinator.latestFields(args.updateIdentity, args.ticket)
    if (latestFields.length === 0) {
      return
    }
    const refreshed = catalog.folderWorkspaces.find(
      (workspace) => workspace.id === args.folderWorkspaceId
    )
    args.set((state) => ({
      folderWorkspaces: refreshed
        ? state.folderWorkspaces.map((workspace) =>
            workspace.id === args.folderWorkspaceId &&
            getFolderWorkspaceHostId(workspace, state.projectGroups) === args.ownerHostId
              ? mergeFolderWorkspaceUpdateResponse(workspace, refreshed, latestFields)
              : workspace
          )
        : state.folderWorkspaces.filter(
            (workspace) =>
              workspace.id !== args.folderWorkspaceId ||
              getFolderWorkspaceHostId(workspace, state.projectGroups) !== args.ownerHostId
          ),
      ...(folderWorkspaceUpdateInvalidatesPathStatus(latestFields) || !refreshed
        ? { folderWorkspacePathStatuses: {} }
        : {})
    }))
    if (!refreshed) {
      args.get().purgeWorktreeTerminalState([
        hostWorktreeTarget({
          id: folderWorkspaceKey(args.folderWorkspaceId),
          hostId: args.ownerHostId
        })
      ])
    }
  } catch (err) {
    console.warn('Failed to reconcile folder workspace after update failure:', err)
  }
}
