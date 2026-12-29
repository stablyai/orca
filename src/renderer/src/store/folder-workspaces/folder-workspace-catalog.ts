import type { AppState, AppStoreGet, AppStoreSet } from '../types'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../../../shared/project/groups/project-group-types'
import { withPairedFolderConnection } from '#shared/folder-workspaces/folder-workspace-host-id'
import { findIndexedProjectGroupOwner } from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import {
  LOCAL_EXECUTION_HOST_ID,
  getConnectionExecutionHostId,
  parseExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId,
  getRepoExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import {
  folderWorkspaceKey,
  parseWorkspaceKey
} from '../../../../shared/workspace/identity/workspace-scope'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import {
  isHostIdentityFenceCurrent,
  type HostIdentityFence
} from '../../runtime/rpc/environment-revisions/host-identity-fence'
import { selectFolderWorkspaces } from '../workspaces/catalog/workspace-record-fields'
import { resolveQualifiedIndexedFolderWorkspace } from '../workspaces/catalog/folder-workspace-record-index'
import { catalogOwnsHost } from '../project-groups/project-group-owner-routing'
import { callRuntimeRpc } from '../../runtime/rpc/calls/runtime-rpc-call'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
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
    if (!catalogOwnsHost(LOCAL_EXECUTION_HOST_ID, hostId)) {
      continue
    }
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
    if (workspace.connectionResolved) {
      return LOCAL_EXECUTION_HOST_ID
    }
    hostByGroupId ??= createFolderWorkspaceHostIndex(projectGroups)
    return getFolderWorkspaceHostIdFromIndex(workspace, hostByGroupId)
  }
}

function getFolderWorkspaceHostIdentity(
  workspace: FolderWorkspace,
  resolveHostId: (workspace: FolderWorkspace) => ExecutionHostId,
  readGroups?: readonly ProjectGroup[]
): string {
  const hostId = resolveHostId(workspace)
  // A paired endpoint stamps its own folders and its SSH targets with the same runtime id.
  let nested: string | null | undefined = null
  if (parseExecutionHostId(hostId)?.kind === 'runtime') {
    // A legacy row's inferred connection can change while the list waits for its groups.
    const confirmed = workspace.connectionResolved ?? !!workspace.connectionId
    nested =
      readGroups && !confirmed
        ? findIndexedProjectGroupOwner(readGroups, workspace.projectGroupId, hostId)?.connectionId
        : workspace.connectionId
  }
  return JSON.stringify([hostId, workspace.id, nested])
}

export function getFolderWorkspaceUpdateIdentity(
  hostId: ExecutionHostId,
  folderWorkspaceId: string
): string {
  return `${hostId}\0${folderWorkspaceId}`
}

function mergeFetchedFolderWorkspacesForHost({
  previous,
  atStart,
  fetched,
  projectGroups,
  hostId
}: {
  previous: readonly FolderWorkspace[]
  atStart: readonly FolderWorkspace[]
  fetched: FolderWorkspace[]
  projectGroups: readonly ProjectGroup[]
  hostId: string
}): {
  folderWorkspaces: readonly FolderWorkspace[]
  removedFolderWorkspaces: readonly FolderWorkspace[]
} {
  const resolveHostId = createFolderWorkspaceHostResolver(projectGroups)
  const readIdentity = (row: FolderWorkspace): string =>
    getFolderWorkspaceHostIdentity(row, resolveHostId, projectGroups)
  // Match surviving instances so an older list cannot undo a concurrent creation or deletion.
  const missing =
    atStart === previous
      ? undefined
      : new Map(atStart.map((row) => [readIdentity(row), row.createdAt]))
  const fetchedIndices = new Map(
    fetched.map((workspace, index) => [
      getFolderWorkspaceHostIdentity(workspace, resolveHostId),
      index
    ])
  )
  let merged: FolderWorkspace[] | undefined
  const preserved: FolderWorkspace[] = []
  const removedFolderWorkspaces: FolderWorkspace[] = []
  for (const workspace of previous) {
    const existingHostId = resolveHostId(workspace)
    const identity = getFolderWorkspaceHostIdentity(workspace, resolveHostId)
    const initialIdentity = missing ? readIdentity(workspace) : identity
    const createdDuringRead = missing && missing.get(initialIdentity) !== workspace.createdAt
    if (!createdDuringRead) {
      missing?.delete(initialIdentity)
    }
    const index = fetchedIndices.get(identity)
    if (
      index !== undefined &&
      workspace.connectionResolved !== false &&
      fetched[index].connectionResolved !== false &&
      workspace.createdAt === fetched[index].createdAt &&
      (workspace.workspaceStatusRevision ?? 0) > (fetched[index].workspaceStatusRevision ?? 0)
    ) {
      merged ??= [...fetched]
      merged[index] = mergeFolderWorkspaceUpdateResponse(fetched[index], workspace, [
        'workspaceStatus'
      ])
    }
    if (!catalogOwnsHost(hostId, existingHostId) || index !== undefined || createdDuringRead) {
      preserved.push(workspace)
    } else {
      removedFolderWorkspaces.push(workspace)
    }
  }
  const rows = merged ?? fetched
  const incoming = preserveLocalSharedUnread(
    hostId,
    missing?.size ? rows.filter((row) => missing.get(readIdentity(row)) !== row.createdAt) : rows,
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
    const ownCopy = selectFolderWorkspaces(state).find(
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
  const resolveOwnHostId = createFolderWorkspaceHostResolver(projectGroups)
  const ownedFolderWorkspaces = fetchedFolderWorkspaces.map((row) =>
    adoptFromEndpoint(target, { kind: 'folderWorkspace', row, resolveOwnHostId })
  )
  return {
    folderWorkspaces: ownedFolderWorkspaces,
    hostId: getRuntimeTargetHostId(target)
  }
}

export function qualifyPairedFolders(
  rows: readonly FolderWorkspace[],
  projectGroups: readonly ProjectGroup[],
  hostId: ExecutionHostId
): FolderWorkspace[] {
  return rows.map((row) =>
    row.executionHostId === hostId && !row.connectionId
      ? withPairedFolderConnection(
          row,
          findIndexedProjectGroupOwner(projectGroups, row.projectGroupId, hostId)
        )
      : row
  )
}

export function mergeFetchedFolderWorkspaceCatalog(
  catalog: FetchedFolderWorkspaceCatalog,
  currentFolderWorkspaces: readonly FolderWorkspace[],
  projectGroups: readonly ProjectGroup[],
  atStart: readonly FolderWorkspace[]
): {
  folderWorkspaces: readonly FolderWorkspace[]
  removedFolderWorkspaces: readonly FolderWorkspace[]
  hostId: ExecutionHostId
} {
  return {
    ...mergeFetchedFolderWorkspacesForHost({
      previous: currentFolderWorkspaces,
      atStart,
      fetched:
        parseExecutionHostId(catalog.hostId)?.kind === 'runtime'
          ? qualifyPairedFolders(catalog.folderWorkspaces, projectGroups, catalog.hostId)
          : catalog.folderWorkspaces,
      projectGroups,
      hostId: catalog.hostId
    }),
    hostId: catalog.hostId
  }
}

/** An endpoint can return another physical folder at the same host-qualified id. */
export function resolveFolderUpdateRow(
  state: Pick<AppState, 'folderWorkspaces' | 'projectGroups' | 'repos'>,
  id: string,
  hostId: ExecutionHostId,
  route: HostIdentityFence['route']
) {
  const result = resolveQualifiedIndexedFolderWorkspace<FolderWorkspace>(state, id, hostId)
  if (
    result.kind === 'selected' &&
    route.target.kind === 'environment' &&
    getConnectionExecutionHostId(result.value.connectionId) !== route.at
  ) {
    return { kind: 'ambiguous' as const }
  }
  return result
}

export async function reconcileFailedFolderWorkspaceUpdate(args: {
  fence: HostIdentityFence
  createdAt: number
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
      args.fence.route.target,
      args.get().projectGroups
    )
    const latestFields = args.coordinator.latestFields(args.updateIdentity, args.ticket)
    if (
      !latestFields.length ||
      !isHostIdentityFenceCurrent(args.fence) ||
      args.coordinator.catalogChanged(args.updateIdentity, args.ticket)
    ) {
      return
    }
    const state = args.get()
    const source = resolveFolderUpdateRow(
      state,
      args.folderWorkspaceId,
      args.ownerHostId,
      args.fence.route
    )
    if (source.kind !== 'selected' || source.value.workspace.createdAt !== args.createdAt) {
      return
    }
    const current = source.value.workspace
    const fetched = selectFolderWorkspaces(catalog)
    // An older endpoint's raw row cannot be paired with cached groups after a refused write.
    if (
      args.fence.route.target.kind === 'environment' &&
      latestFields.includes('workspaceStatus') &&
      fetched.some(
        (row) => row.id === args.folderWorkspaceId && !row.connectionId && !row.connectionResolved
      )
    ) {
      return
    }
    const result = resolveFolderUpdateRow(
      {
        folderWorkspaces: fetched,
        projectGroups: state.projectGroups,
        repos: state.repos
      },
      args.folderWorkspaceId,
      args.ownerHostId,
      args.fence.route
    )
    if (result.kind === 'ambiguous') {
      return
    }
    const refreshed = result.kind === 'selected' ? result.value.workspace : undefined
    const rows = selectFolderWorkspaces(state)
    args.set({
      folderWorkspaces: refreshed
        ? rows.map((workspace) =>
            workspace === current
              ? mergeFolderWorkspaceUpdateResponse(current, refreshed, latestFields, {
                  rejectOlderResponse: true
                })
              : workspace
          )
        : rows.filter((workspace) => workspace !== current),
      ...(folderWorkspaceUpdateInvalidatesPathStatus(latestFields) || !refreshed
        ? { folderWorkspacePathStatuses: {} }
        : {})
    })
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
