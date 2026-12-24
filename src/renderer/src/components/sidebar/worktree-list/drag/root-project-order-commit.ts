import type { AppState } from '@/store/types'
import {
  sidebarRepos,
  matchesMembership
} from '../../../../../../shared/project/groups/project-group-membership-overrides'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { PROJECT_ROOT_ORDER_RUNTIME_CAPABILITY } from '../../../../../../shared/project/groups/project-group-order-capability'
import { runtimeEnvironmentSupportsCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'
import '@/store/project-groups/project-group-owner-routing'
import type { RepoSlice } from '@/store/repos/repo-state'
import { getIndexedReposById } from '@/store/repos/repository-catalog-index'
import { getRootProjectOrderUpdatesForSidebarDrop } from './root-project-header-drop'

export type RootProjectDrop = {
  visibleKeys: readonly string[]
  draggedKey: string
  dropIndex: number
}

export function planRootProjectDrop(
  state: Pick<RepoSlice, 'repos' | 'projectGroups'>,
  args: RootProjectDrop
) {
  const updates = getRootProjectOrderUpdatesForSidebarDrop({
    ...args,
    repos: state.repos,
    projectGroups: state.projectGroups
  })
  if (updates.length === 0) {
    return { groupUpdates: [], repoUpdates: [] }
  }
  const groupCopiesById = Map.groupBy(state.projectGroups, (group) => group.id)
  const groupUpdates = updates.flatMap((update) => {
    if (update.entry.kind !== 'group') {
      return []
    }
    const groupId = update.entry.group.id
    return (groupCopiesById.get(groupId) ?? []).map((group) => ({ ...update, group }))
  })
  const repoUpdates = updates.flatMap((update) => {
    if (update.entry.kind !== 'repo' || update.rootProjectOrder === undefined) {
      return []
    }
    const repoId = update.entry.repo.id
    const order = update.rootProjectOrder
    return getIndexedReposById(state.repos, repoId)
      .filter((repo) => !repo.projectGroupId || !groupCopiesById.has(repo.projectGroupId))
      .map((repo) => ({ repo, order }))
  })
  return { groupUpdates, repoUpdates }
}

export async function saveRootProjectOrderForSidebarDrop(
  args: RootProjectDrop & {
    getState: () => Pick<
      AppState,
      | 'repos'
      | 'projectGroups'
      | 'updateRepo'
      | 'updateProjectGroups'
      | 'projectGroupMembershipOverrides'
      | 'changeRootPlacementOrder'
    >
    onCommit: () => void
  }
): Promise<boolean> {
  const state = args.getState()
  const { groupUpdates, repoUpdates } = planRootProjectDrop(
    { repos: sidebarRepos(state), projectGroups: state.projectGroups },
    args
  )
  if (!groupUpdates.length && !repoUpdates.length) {
    return true
  }
  const targets = groupUpdates.flatMap((update) => {
    const target = ipcOrRuntimeTargetForHostId(getRepoExecutionHostId(update.group))
    return update.rootProjectOrder !== undefined && target?.kind === 'environment'
      ? [target.environmentId]
      : []
  })
  targets.push(
    ...repoUpdates.flatMap(({ repo }) => {
      const target = ipcOrRuntimeTargetForHostId(getRepoExecutionHostId(repo))
      const local = state.projectGroupMembershipOverrides?.some(
        (entry) => entry.groupId === null && matchesMembership(entry, repo)
      )
      return !local && repo.projectGroupOrder === undefined && target?.kind === 'environment'
        ? [target.environmentId]
        : []
    })
  )
  // Older servers cannot restore absent repo ranks or persist root group ranks.
  const supported = await Promise.all(
    [...new Set(targets)].map((environmentId) =>
      runtimeEnvironmentSupportsCapability(environmentId, PROJECT_ROOT_ORDER_RUNTIME_CAPABILITY)
    )
  )
  const live = args.getState()
  if (
    supported.includes(false) ||
    live.repos !== state.repos ||
    live.projectGroups !== state.projectGroups ||
    live.projectGroupMembershipOverrides !== state.projectGroupMembershipOverrides
  ) {
    return false
  }
  args.onCommit()
  const mutations: { save: () => Promise<boolean>; restore: () => Promise<boolean> }[] = []
  if (groupUpdates.length > 0) {
    mutations.push({
      save: () =>
        state.updateProjectGroups(
          groupUpdates.map(({ group, rootProjectOrder, tabOrder }) => ({
            groupId: group.id,
            hostId: getRepoExecutionHostId(group),
            updates: {
              ...(rootProjectOrder !== undefined ? { rootProjectOrder } : {}),
              ...(tabOrder !== undefined ? { tabOrder } : {})
            }
          }))
        ),
      restore: () =>
        Promise.all(
          groupUpdates.map(({ group, rootProjectOrder, tabOrder }) =>
            state
              .updateProjectGroups([
                {
                  groupId: group.id,
                  hostId: getRepoExecutionHostId(group),
                  updates: {
                    ...(rootProjectOrder !== undefined
                      ? { rootProjectOrder: group.rootProjectOrder ?? null }
                      : {}),
                    ...(tabOrder !== undefined ? { tabOrder: group.tabOrder } : {})
                  }
                }
              ])
              .catch(() => false)
          )
        ).then((results) => results.every(Boolean))
    })
  }
  for (const { repo, order } of repoUpdates) {
    const placement = state.projectGroupMembershipOverrides?.find(
      (entry) => entry.groupId === null && matchesMembership(entry, repo)
    )
    if (placement) {
      let applied = false
      mutations.push({
        save: async () => {
          applied = await state.changeRootPlacementOrder(repo, placement, order)
          return applied
        },
        restore: () =>
          applied
            ? state.changeRootPlacementOrder(repo, { ...placement, order }, placement.order)
            : Promise.resolve(true)
      })
      continue
    }
    const hostId = getRepoExecutionHostId(repo)
    mutations.push({
      save: () =>
        state.updateRepo(repo.id, { projectGroupOrder: order }, { hostId, expectedRepo: repo }),
      restore: () =>
        state.updateRepo(
          repo.id,
          { projectGroupOrder: repo.projectGroupOrder ?? null },
          { hostId, expectedRepo: repo }
        )
    })
  }
  const saved = await Promise.all(mutations.map((mutation) => mutation.save().catch(() => false)))
  if (saved.every(Boolean)) {
    return true
  }
  // A failed owner must not leave successful copies reordered; restore every attempted write.
  await Promise.all(mutations.map((mutation) => mutation.restore().catch(() => false)))
  return false
}

type RootOrderRequest = Parameters<typeof saveRootProjectOrderForSidebarDrop>[0]
const rootProjectOrderCommitChains = new WeakMap<RootOrderRequest['getState'], Promise<void>>()

export function enqueueRootProjectOrderForSidebarDrop(args: RootOrderRequest): Promise<boolean> {
  const previous = rootProjectOrderCommitChains.get(args.getState) ?? Promise.resolve()
  const saved = previous.then(() => saveRootProjectOrderForSidebarDrop(args))
  rootProjectOrderCommitChains.set(
    args.getState,
    saved.then(
      () => {},
      () => {}
    )
  )
  return saved
}
