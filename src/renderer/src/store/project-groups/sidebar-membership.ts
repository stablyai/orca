import type { RepoSlice } from '../repos/repo-state'
import { getRepoRowIdentity } from '../repos/repo-host-identity'
import { persistedUIValuesEqual } from '../../../../shared/collections/persisted-ui-equality'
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
      const save = window.api.ui.saveSidebarMemberships
      if (!save) {
        throw new Error('Project placement persistence unavailable')
      }
      let expected = get().projectGroupMembershipOverrides
      for (let attempt = 0; attempt < 3; attempt++) {
        const entries = edit(expected)
        if (entries === expected) {
          return
        }
        const result = await save({ expected, entries })
        set({ projectGroupMembershipOverrides: result.entries })
        if (result.saved) {
          return
        }
        expected = result.entries
      }
      throw new Error('Project placements changed in another window')
    })
    pending = write.catch(() => {})
    return write
  }
}

// A stale save or compensation must never change a newer placement or fall through to native IPC.
export function replaceMembership(
  repo: Repo,
  expected: ProjectGroupMembershipOverride | undefined,
  next?: ProjectGroupMembershipOverride
): Edit {
  return (entries) => {
    const index = entries.findIndex((entry) => matchesMembership(entry, repo))
    if (!persistedUIValuesEqual(entries[index], expected)) {
      throw new Error('Project placement changed')
    }
    if (index === -1) {
      return next ? [...entries, next] : entries
    }
    return next ? entries.with(index, next) : entries.toSpliced(index, 1)
  }
}

export function serializeProjectMoves(
  move: RepoSlice['moveProjectToGroup']
): RepoSlice['moveProjectToGroup'] {
  const pending = new Map<string, Promise<boolean>>()
  return (project, ...args) => {
    const key = getRepoRowIdentity(project)
    const previous = pending.get(key)
    const run = () => move(project, ...args)
    const task = previous ? previous.then(run, run) : run()
    pending.set(key, task)
    return task.finally(() => {
      if (pending.get(key) === task) {
        pending.delete(key)
      }
    })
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
  return replaceMembership(
    repo,
    state.projectGroupMembershipOverrides.find((item) => matchesMembership(item, repo)),
    entry
  )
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
