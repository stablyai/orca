import type { AppStoreGet, AppStoreSet } from '../types'
import type { RepoSlice } from '../repos/repo-state'
import type {
  ProjectGroup,
  ProjectGroupMutation
} from '../../../../shared/project/groups/project-group-types'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  catalogOwnsHost,
  resolveProjectGroupOwnerHostId,
  runtimeTargetForProjectGroupOwner
} from './project-group-owner-routing'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { getRuntimeTargetHostId } from '../../runtime/rpc/targets/runtime-client-target'
import { adoptFromEndpoint } from '../host-catalog/endpoint-catalog-adoption'
import { persistProjectGroupUpdates } from './project-group-update-persistence'
import { getProjectGroupCopyMutations } from './project-group-host-copies'

export function createProjectGroupBatchUpdateAction(
  set: AppStoreSet,
  get: AppStoreGet
): RepoSlice['updateProjectGroups'] {
  return async (mutations) => {
    const state = get()
    const batches = new Map<
      string,
      {
        target: RuntimeClientTarget
        mutations: (ProjectGroupMutation & { ownerHostId: string | null })[]
      }
    >()
    const routed = new Set<string>()
    const copyMutations = getProjectGroupCopyMutations(state.projectGroups, mutations)
    for (const [index, { groupId, updates, hostId }] of [
      ...mutations,
      ...copyMutations
    ].entries()) {
      const target = runtimeTargetForProjectGroupOwner(state, groupId, hostId)
      if (!target) {
        return false
      }
      const ownerHostId = resolveProjectGroupOwnerHostId(state, groupId, hostId)
      const key = getRuntimeTargetHostId(target)
      const routeKey = `${key}\u0000${groupId}`
      // Why: a copy on a host the caller's own mutation already reaches would apply twice.
      if (index >= mutations.length && routed.has(routeKey)) {
        continue
      }
      routed.add(routeKey)
      let batch = batches.get(key)
      if (!batch) {
        batch = { target, mutations: [] }
        batches.set(key, batch)
      }
      batch.mutations.push({ groupId, updates, ownerHostId })
    }
    const results = await Promise.all(
      [...batches.values()].map(async ({ target, mutations }) => {
        try {
          const groups = await persistProjectGroupUpdates(target, mutations)
          return groups.map((group, index) => ({
            group: group ? adoptFromEndpoint(target, { kind: 'projectGroup', row: group }) : null,
            ownerHostId: mutations[index].ownerHostId,
            groupId: mutations[index].groupId
          }))
        } catch (err) {
          console.error('Failed to update project groups:', err)
          return mutations.map(({ ownerHostId, groupId }) => ({
            group: null,
            ownerHostId,
            groupId
          }))
        }
      })
    )
    const updatedById = new Map<string, Map<string | null, ProjectGroup>>()
    let saved = true
    for (const { group, groupId, ownerHostId } of results.flat()) {
      if (!group) {
        saved = false
        continue
      }
      let owners = updatedById.get(groupId)
      if (!owners) {
        owners = new Map()
        updatedById.set(groupId, owners)
      }
      owners.set(ownerHostId, group)
    }
    if (updatedById.size > 0) {
      set((s) => ({
        projectGroups: s.projectGroups.map((group) => {
          const owners = updatedById.get(group.id)
          const hostId = getRepoExecutionHostId(group)
          return (
            owners?.get(hostId) ??
            (catalogOwnsHost('local', hostId) ? owners?.get('local') : undefined) ??
            owners?.get(null) ??
            group
          )
        }),
        folderWorkspacePathStatuses: {}
      }))
    }
    return saved
  }
}
