import {
  getRepoExecutionHostId,
  getRepoSshConnectionId
} from '../../../../shared/execution-host/execution-host'
import { getNextProjectGroupOrder } from '../../../../shared/project/groups/project-groups'
import {
  matchesMembership,
  sidebarRepos,
  type ProjectGroupMembershipOverride
} from '../../../../shared/project/groups/project-group-membership-overrides'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { ProjectGroup } from '../../../../shared/project/groups/project-group-types'
import type { AppState } from '../types'
import type { StateCreator } from 'zustand'
import { isProjectGroupJoinableFromCatalog } from './project-group-owner-routing'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'

type Edit = (entries: ProjectGroupMembershipOverride[]) => ProjectGroupMembershipOverride[]

export function createMembershipWriter(
  set: Parameters<StateCreator<AppState>>[0],
  get: () => AppState
) {
  // Read the latest list after the previous save, including when a root reorder edits several rows.
  let pending = Promise.resolve()
  return (edit: Edit) => {
    const write = pending.then(async () => {
      const entries = get().projectGroupMembershipOverrides
      const next = edit(entries)
      if (next === entries) {
        return
      }
      await window.api.ui.set({ projectGroupMembershipOverrides: next })
      set({ projectGroupMembershipOverrides: next })
    })
    pending = write.catch(() => {})
    return write
  }
}

export function localMembershipEdit(
  state: AppState,
  repo: Repo,
  target: RuntimeClientTarget,
  group: ProjectGroup | undefined,
  order?: number
): Edit | null {
  const groupId = group?.id ?? null
  if (
    group
      ? isProjectGroupJoinableFromCatalog(state.projectGroups, group.id, target)
      : !state.projectGroupMembershipOverrides.some((entry) => matchesMembership(entry, repo))
  ) {
    return null
  }
  const connectionId = getRepoSshConnectionId(repo)
  const entry: ProjectGroupMembershipOverride = {
    hostId: getRepoExecutionHostId(repo),
    repoId: repo.id,
    groupId,
    ...(connectionId ? { connectionId } : {}),
    ...(group ? { groupHostId: getRepoExecutionHostId(group) } : {}),
    order: order ?? getNextProjectGroupOrder(sidebarRepos(state), groupId)
  }
  return (entries) => [...entries.filter((item) => !matchesMembership(item, repo)), entry]
}

export function withoutDeletedGroups(removed: readonly ProjectGroup[]): Edit {
  return (entries) => {
    const next = entries.filter(
      (entry) =>
        !removed.some(
          (group) =>
            group.id === entry.groupId && getRepoExecutionHostId(group) === entry.groupHostId
        )
    )
    return next.length === entries.length ? entries : next
  }
}
