import type { AppStoreGet, AppStoreSet } from '@/store/types'
import type {
  ProjectGroup,
  ProjectGroupMutation,
  ProjectGroupUpdate
} from '#shared/project/groups/project-group-types'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { getRepoExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import { PROJECT_GROUP_CREATE_WITH_ID_RUNTIME_CAPABILITY } from '#shared/project/groups/project-group-order-capability'
import { runtimeEnvironmentSupportsCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { adoptFromEndpoint } from '@/store/host-catalog/endpoint-catalog-adoption'
import {
  isProjectGroupJoinableFromCatalog,
  projectGroupMatchesOwnerHost
} from './project-group-owner-routing'
import { persistProjectGroupUpdate } from './project-group-update-persistence'
import type { DeleteProjectGroupWithContainedProjectsResult } from '@/store/repos/repo-state'

type HostedProjectGroupMutation = ProjectGroupMutation & { hostId?: ExecutionHostId }

/**
 * Hosts holding a copy of one group, in catalog order. A group whose projects run on several
 * hosts has one same-id copy per host, and the sidebar draws them as one group.
 */
export function getProjectGroupCopyHostIds(
  projectGroups: readonly ProjectGroup[],
  groupId: string
): ExecutionHostId[] {
  const hostIds = projectGroups
    .filter((group) => group.id === groupId)
    .map((group) => getRepoExecutionHostId(group))
  return [...new Set(hostIds)]
}

/** Hosts a group delete reaches: the named host's section only, otherwise every copy. */
export function getProjectGroupDeleteHostIds(
  projectGroups: readonly ProjectGroup[],
  groupId: string,
  hostId: ExecutionHostId | undefined
): (ExecutionHostId | undefined)[] {
  const copyHostIds = getProjectGroupCopyHostIds(projectGroups, groupId)
  return hostId || copyHostIds.length < 2 ? [hostId] : copyHostIds
}

// Why: setup hooks hold host-specific commands, so only presentation and order are shared.
function pickSharedProjectGroupUpdates(updates: ProjectGroupUpdate): ProjectGroupUpdate | null {
  const { name, color, isCollapsed, tabOrder, rootProjectOrder } = updates
  const shared: ProjectGroupUpdate = {
    ...(name !== undefined && { name }),
    ...(color !== undefined && { color }),
    ...(isCollapsed !== undefined && { isCollapsed }),
    ...(tabOrder !== undefined && { tabOrder }),
    ...(rootProjectOrder !== undefined && { rootProjectOrder })
  }
  return Object.keys(shared).length > 0 ? shared : null
}

/**
 * The extra mutations that carry a rename, color, collapse or reorder to every host copy of a
 * group. The caller routes its own mutations first and skips copies on a host it already covers.
 * Example: getProjectGroupCopyMutations(groups, [{ groupId, updates: { name: 'Home' } }])
 */
export function getProjectGroupCopyMutations(
  projectGroups: readonly ProjectGroup[],
  mutations: readonly HostedProjectGroupMutation[]
): HostedProjectGroupMutation[] {
  const copies: HostedProjectGroupMutation[] = []
  for (const mutation of mutations) {
    const shared = pickSharedProjectGroupUpdates(mutation.updates)
    const copyHostIds = getProjectGroupCopyHostIds(projectGroups, mutation.groupId)
    if (!shared || copyHostIds.length < 2) {
      continue
    }
    for (const hostId of copyHostIds) {
      copies.push({ groupId: mutation.groupId, updates: shared, hostId })
    }
  }
  return copies
}

async function hostAcceptsGroupCopies(target: RuntimeClientTarget): Promise<boolean> {
  if (target.kind === 'local') {
    return true
  }
  return runtimeEnvironmentSupportsCapability(
    target.environmentId,
    PROJECT_GROUP_CREATE_WITH_ID_RUNTIME_CAPABILITY
  )
}

async function createProjectGroupCopy(
  target: RuntimeClientTarget,
  source: ProjectGroup
): Promise<ProjectGroup> {
  const input = {
    id: source.id,
    name: source.name,
    parentGroupId: source.parentGroupId,
    createdFrom: 'manual' as const
  }
  const created =
    target.kind === 'local'
      ? await window.api.projectGroups.create(input)
      : (await callRuntimeRpc(target, 'projectGroup.create', input, { timeoutMs: 15_000 })).group
  if (created.id !== source.id) {
    throw new Error(
      `Host saved project group copy as "${created.id}"; expected the shared id "${source.id}"`
    )
  }
  // Why: the sidebar shows the newest copy's fields, so the copy must match before it lands.
  const synced = await persistProjectGroupUpdate(target, source.id, {
    name: source.name,
    color: source.color,
    isCollapsed: source.isCollapsed,
    tabOrder: source.tabOrder,
    ...(source.parentGroupId ? {} : { rootProjectOrder: source.rootProjectOrder ?? null })
  })
  return synced ?? created
}

/**
 * Makes `groupId` joinable on `target`'s host by saving a same-id copy there, ancestors first.
 * Returns false when the group is unknown or the host predates shared group ids.
 * Example: if (await ensureProjectGroupOnHost(set, get, groupId, target)) moveProject(...)
 */
export async function ensureProjectGroupOnHost(
  set: AppStoreSet,
  get: AppStoreGet,
  groupId: string,
  target: RuntimeClientTarget,
  visited = new Set<string>()
): Promise<boolean> {
  if (isProjectGroupJoinableFromCatalog(get().projectGroups, groupId, target)) {
    return true
  }
  const source = get().projectGroups.find((group) => group.id === groupId)
  if (!source || visited.has(groupId) || !(await hostAcceptsGroupCopies(target))) {
    return false
  }
  visited.add(groupId)
  if (
    source.parentGroupId &&
    !(await ensureProjectGroupOnHost(set, get, source.parentGroupId, target, visited))
  ) {
    return false
  }
  const copy = adoptFromEndpoint(target, {
    kind: 'projectGroup',
    row: await createProjectGroupCopy(target, source)
  })
  const copyHostId = getRepoExecutionHostId(copy)
  set((s) => ({
    projectGroups: [
      ...s.projectGroups.filter(
        (group) => !projectGroupMatchesOwnerHost(group, groupId, copyHostId)
      ),
      copy
    ],
    folderWorkspacePathStatuses: {}
  }))
  return true
}

/**
 * One result for a group deleted from each host holding a copy, all of which succeeded.
 * A copy already gone counts as deleted unless every copy was.
 * Example: mergeProjectGroupDeleteResults(groupId, [wslResult, windowsResult])
 */
export function mergeProjectGroupDeleteResults(
  groupId: string,
  results: readonly DeleteProjectGroupWithContainedProjectsResult[]
): DeleteProjectGroupWithContainedProjectsResult {
  const deleted = results.filter((result) => result.status === 'deleted-group')
  if (deleted.length === 0) {
    return {
      status: 'missing-group',
      groupId,
      requestedProjectIds: results.flatMap((result) => result.requestedProjectIds),
      removedProjectIds: [],
      failedProjectRemovals: []
    }
  }
  return {
    status: 'deleted-group',
    groupId,
    requestedProjectIds: results.flatMap((result) => result.requestedProjectIds),
    removedProjectIds: deleted.flatMap((result) => result.removedProjectIds),
    failedProjectRemovals: deleted.flatMap((result) => result.failedProjectRemovals)
  }
}
