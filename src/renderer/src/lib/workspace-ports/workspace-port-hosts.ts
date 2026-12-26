import { parseRelayedWslHostEnvironmentId } from '../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { authorityKey } from '../../../../shared/execution-host/host-authority'
import {
  folderWorkspaceKey,
  parseWorkspaceKey
} from '../../../../shared/workspace/identity/workspace-scope'
import { blocksFolderWorkspaceActivation } from '../../../../shared/folder-workspaces/folder-workspace-path-status'
import { getRuntimeEnvironmentIdForFolderWorkspace } from '@/lib/workspace/ownership/folder-workspace-runtime-owner'
import { resolveOwner, resolveOwnerOfRoute } from '@/lib/workspace/ownership/resolve-owner'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { isWorktreeRetiredByRemoval } from '../../../../shared/worktree/removal/removal-visibility'
import { routeForOwner } from '@/lib/workspace/ownership/worktree-owner-route'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { buildExecutionHostRegistry } from '../../../../shared/execution-host/execution-host-registry'
import { runtimeRpcTargetForAuthorityKey } from '@/runtime/rpc/targets/runtime-client-target'
import { isRemovedRuntimeHostId } from '@/store/host-catalog/removed-runtime-host-rows'
import type { AppState } from '@/store/types'
import { getCachedHasAnyWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { getIndexedRepoExecutionHostLookup } from '@/lib/workspace/ownership/repo-owner-index'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { resolveWorktreeExecutionHost } from '../../../../shared/execution-host/worktree-execution-host-resolution'
import { getFolderWorkspaceHostId } from '../../../../shared/folder-workspaces/folder-workspace-host-id'

type PortHost = ExecutionHostId | null
function hostIndex<Row, Dependencies>() {
  const cache = new WeakMap<readonly Row[], { dependencies: Dependencies; hosts: Set<PortHost> }>()
  return (rows: readonly Row[], dependencies: Dependencies, resolve: (row: Row) => PortHost) => {
    const cached = cache.get(rows)
    if (cached && cached.dependencies === dependencies) {
      return cached.hosts
    }
    const hosts = new Set<PortHost>()
    for (const row of rows) {
      hosts.add(resolve(row))
    }
    cache.set(rows, { dependencies, hosts })
    return hosts
  }
}

const folderHosts = hostIndex<AppState['folderWorkspaces'][number], AppState['projectGroups']>()
const repoHosts = hostIndex<AppState['worktreesByRepo'][string][number], AppState['repos']>()

export function selectWorkspacePortHosts(
  state: Pick<AppState, 'repos' | 'worktreesByRepo' | 'folderWorkspaces' | 'projectGroups'>
): Set<ExecutionHostId | null> {
  const hosts = new Set(
    folderHosts(selectFolderWorkspaces(state), state.projectGroups, (folder) =>
      getFolderWorkspaceHostId(folder, state.projectGroups)
    )
  )
  const worktrees = selectWorktreesByRepo(state)
  if (!getCachedHasAnyWorktrees(worktrees)) {
    return hosts
  }
  const lookup = getIndexedRepoExecutionHostLookup(state.repos)
  const resolve = (row: AppState['worktreesByRepo'][string][number]): PortHost => {
    const runtime = row.runtimeOwnerEnvironmentId?.trim()
    if (runtime) {
      return toRuntimeExecutionHostId(runtime)
    }
    if (row.hostId) {
      return row.hostId
    }
    const owner = resolveWorktreeExecutionHost(lookup, row)
    return owner.kind === 'resolved' ? owner.hostId : null
  }
  for (const rows of Object.values(worktrees)) {
    for (const host of repoHosts(rows, state.repos, resolve)) {
      hosts.add(host)
    }
  }
  return hosts
}

export function workspacePortScanTargets(
  registry: Pick<AppState, 'repos' | 'settings' | 'removedRuntimeEnvironmentIds'> & {
    sharedHosts: readonly { environmentId: string }[]
    relayedHosts: ReadonlyMap<string, unknown>
  },
  workspaceHosts: ReadonlySet<ExecutionHostId | null>,
  activeHost: ExecutionHostId | null
) {
  const hosts = new Set(buildExecutionHostRegistry(registry).map((host) => host.id))
  if (activeHost) {
    hosts.add(activeHost)
  }
  // Folder-only runtimes can be absent from both the repo catalog and the focused host.
  for (const host of workspaceHosts) {
    if (host) {
      hosts.add(host)
    }
  }
  // Shared agents expose workspace rows but do not share workspacePorts.scan.
  for (const { environmentId } of registry.sharedHosts) {
    hosts.delete(toRuntimeExecutionHostId(environmentId))
  }
  return (
    [...hosts]
      .filter((host) => !isRemovedRuntimeHostId(host, registry.removedRuntimeEnvironmentIds))
      .map(runtimeRpcTargetForAuthorityKey)
      .filter((target) => target !== null)
      // A browser can't list ports; the ones it shows are all its server's.
      .filter((target) => target.kind !== 'local' || !isPairedWebClientWindow())
      // The focused workspace or an old repo row can outlive its distro listing.
      .filter(
        (target) =>
          target.kind === 'local' ||
          !parseRelayedWslHostEnvironmentId(target.environmentId) ||
          registry.relayedHosts.has(target.environmentId)
      )
  )
}

/** A streamed browser tab must name a workspace on the endpoint that reported the listener. */
export function workspaceForExternalPort(
  state: WorktreeRuntimeOwnerState &
    Pick<AppState, 'getKnownWorktreeById' | 'getFreshFolderWorkspacePathStatus'>,
  host: ExecutionHostId
): string | null {
  const canActivate = (workspaceId: string): boolean => {
    // Activation can reject a physical local twin or resolve it through the detected catalog.
    const row = state.getKnownWorktreeById(workspaceId, host)
    if (!row || isWorktreeRetiredByRemoval(row)) {
      return false
    }
    const route = routeForOwner(row)
    const owner = route?.runtimeEnvironmentId
      ? resolveOwnerOfRoute(state, workspaceId, route)
      : resolveOwner(state, { workspaceId, hostId: row.hostId })
    if (owner.kind !== 'resolved' || authorityKey(owner.owner) !== host) {
      return false
    }
    const scope = parseWorkspaceKey(workspaceId)
    if (scope?.type !== 'folder') {
      return true
    }
    const { folderWorkspaceId } = scope
    const runtimeEnvironmentId = getRuntimeEnvironmentIdForFolderWorkspace(
      state,
      folderWorkspaceId,
      host
    )
    const status = state.getFreshFolderWorkspacePathStatus(
      { scope: 'folder-workspace', folderWorkspaceId },
      { runtimeEnvironmentId }
    )
    return !blocksFolderWorkspaceActivation(status)
  }
  const active = state.activeWorktreeId
  if (active && canActivate(active)) {
    return active
  }
  for (const rows of Object.values(selectWorktreesByRepo(state) ?? {})) {
    const row = rows.find(({ id }) => canActivate(id))
    if (row) {
      return row.id
    }
  }
  for (const folder of selectFolderWorkspaces(state) ?? []) {
    const id = folderWorkspaceKey(folder.id)
    if (canActivate(id)) {
      return id
    }
  }
  for (const { worktrees } of Object.values(selectDetectedWorktreesByRepo(state) ?? {})) {
    const row = worktrees.find(({ id }) => canActivate(id))
    if (row) {
      return row.id
    }
  }
  return null
}
