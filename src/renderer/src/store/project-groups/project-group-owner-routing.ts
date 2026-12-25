import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { ProjectGroup } from '../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { findIndexedProjectGroupOwner } from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import {
  getRuntimeTargetHostId,
  ipcOrRuntimeTargetForHostId
} from '@/runtime/rpc/targets/runtime-client-target'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'

type ProjectGroupOwnerRecord = Pick<ProjectGroup, 'id' | 'connectionId' | 'executionHostId'>
type RoutingSettings = Pick<GlobalSettings, 'activeRuntimeEnvironmentId'> | null | undefined

type ProjectGroupOwnerRoutingState = {
  projectGroups: readonly ProjectGroupOwnerRecord[]
  settings: RoutingSettings
}

// Normalize legacy padded/invalid host stamps so routing and catalog identity agree.

export function catalogOwnsHost(catalogHostId: string, rowHostId: string): boolean {
  if (catalogHostId !== LOCAL_EXECUTION_HOST_ID) {
    return catalogHostId === rowHostId
  }
  return parseExecutionHostId(rowHostId)?.kind !== 'runtime'
}

export function projectGroupMatchesOwnerHost(
  group: ProjectGroupOwnerRecord,
  groupId: string,
  ownerHostId: ExecutionHostId | null
): boolean {
  if (group.id !== groupId) {
    return false
  }
  return ownerHostId ? catalogOwnsHost(ownerHostId, getRepoExecutionHostId(group)) : true
}

export function getCurrentProjectGroup(
  projectGroups: readonly ProjectGroup[],
  repo: Repo
): ProjectGroup | null {
  const id = repo.projectGroupId
  if (!id) {
    return null
  }
  const hostId = getRepoExecutionHostId(repo)
  const owner = findIndexedProjectGroupOwner(projectGroups, id, hostId)
  if (owner) {
    return owner
  }
  // Direct SSH projects can join the local catalog's groups.
  const catalog = ipcOrRuntimeTargetForHostId(hostId)
  if (catalog?.kind !== 'local') {
    return null
  }
  const matches = projectGroups.filter((group) =>
    projectGroupMatchesOwnerHost(group, id, LOCAL_EXECUTION_HOST_ID)
  )
  return matches.length === 1 ? matches[0] : null
}

export function resolveProjectGroupOwnerHostId(
  state: ProjectGroupOwnerRoutingState,
  groupId: string,
  hostId?: ExecutionHostId
): ExecutionHostId | null {
  const owner = findIndexedProjectGroupOwner(state.projectGroups, groupId, hostId)
  if (!owner) {
    return null
  }
  if (hostId) {
    return hostId
  }
  // Why: an unstamped row carries no owner, so keep the focused-host behavior instead of assuming local.
  if (!owner.executionHostId && !owner.connectionId) {
    return null
  }
  return getRepoExecutionHostId(owner)
}

/** Route group mutations to owner; null without a row. Direct SSH groups use this app’s catalog/IPC. */
export function runtimeTargetForProjectGroupOwner(
  state: Pick<ProjectGroupOwnerRoutingState, 'projectGroups'>,
  groupId: string,
  hostId?: ExecutionHostId
): RuntimeClientTarget | null {
  const owner = findIndexedProjectGroupOwner(state.projectGroups, groupId, hostId)
  return owner ? ipcOrRuntimeTargetForHostId(hostId ?? getRepoExecutionHostId(owner)) : null
}

function groupBelongsToCatalog(
  group: ProjectGroupOwnerRecord,
  catalogHostId: ExecutionHostId
): boolean {
  const groupCatalog = ipcOrRuntimeTargetForHostId(getRepoExecutionHostId(group))
  return groupCatalog !== null && getRuntimeTargetHostId(groupCatalog) === catalogHostId
}

/** Refuse known groups absent from the target catalog; host would silently clear unknown membership. */
export function isProjectGroupJoinableFromCatalog(
  projectGroups: readonly ProjectGroupOwnerRecord[],
  groupId: string,
  catalog: RuntimeClientTarget
): boolean {
  const catalogHostId = getRuntimeTargetHostId(catalog)
  const copies = projectGroups.filter((group) => group.id === groupId)
  return copies.length === 0 || copies.some((group) => groupBelongsToCatalog(group, catalogHostId))
}

/** Host each Move to group entry is saved on, keyed by group id; empty when the project can join them all. */
export function getProjectGroupMoveTargetHosts(
  projectGroups: readonly ProjectGroupOwnerRecord[],
  moveTargets: readonly ProjectGroupOwnerRecord[],
  project: Pick<Repo, 'connectionId' | 'executionHostId'>
): ReadonlyMap<string, ExecutionHostId> {
  const hosts = new Map<string, ExecutionHostId>()
  const catalog = ipcOrRuntimeTargetForHostId(getRepoExecutionHostId(project))
  if (!catalog) {
    return hosts
  }
  const catalogHostId = getRuntimeTargetHostId(catalog)
  const joinableById = new Map<string, boolean>()
  for (const group of projectGroups) {
    const id = group.id
    if (!joinableById.get(id)) {
      joinableById.set(id, groupBelongsToCatalog(group, catalogHostId))
    }
  }
  let hasOtherHost = false
  for (const group of moveTargets) {
    const joinable = joinableById.get(group.id) ?? true
    hasOtherHost ||= !joinable
    // An SSH group is saved in this app's catalog, not on the SSH host it is stamped with.
    const groupHostId = getRepoExecutionHostId(group)
    const savedIn = joinable ? catalog : ipcOrRuntimeTargetForHostId(groupHostId)
    hosts.set(group.id, savedIn ? getRuntimeTargetHostId(savedIn) : groupHostId)
  }
  return hasOtherHost ? hosts : new Map()
}
