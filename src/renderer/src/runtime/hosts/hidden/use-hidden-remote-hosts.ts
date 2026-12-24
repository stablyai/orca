import { useMemo, useSyncExternalStore } from 'react'
import {
  getRepoExecutionHostId,
  getWorktreeExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import {
  getHiddenExecutionHostIdSet,
  isExecutionHostHidden
} from '../../../../../shared/execution-host/hidden-remote-hosts'
import {
  readRelayedWslHosts,
  relayedWslHostsSnapshot,
  subscribeRelayedWslHosts
} from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { ProjectGroup } from '../../../../../shared/project/groups/project-group-types'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import type { Worktree } from '../../../../../shared/worktree/types'

/** Reactive set of hidden remote execution host IDs (expanded across managed SSH pairs and relayed WSL hosts). */
export function useHiddenExecutionHostIds(): ReadonlySet<ExecutionHostId> {
  const hiddenExecutionHostIds = useAppStoreKey(
    'settings',
    (settings) => settings?.hiddenExecutionHostIds
  )
  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments')
  const relayedWslSnapshot = useSyncExternalStore(
    subscribeRelayedWslHosts,
    relayedWslHostsSnapshot,
    relayedWslHostsSnapshot
  )
  return useMemo(
    () =>
      getHiddenExecutionHostIdSet(
        { hiddenExecutionHostIds },
        {
          runtimeEnvironments,
          relayedWslHosts: relayedWslSnapshot.size > 0 ? readRelayedWslHosts() : undefined
        }
      ),
    [hiddenExecutionHostIds, runtimeEnvironments, relayedWslSnapshot]
  )
}

/** Drop activity threads whose owning host is hidden. Unstamped rows resolve against local. */
export function filterThreadsForHiddenHosts<
  T extends {
    worktree: Pick<Worktree, 'hostId'>
    repo?: Pick<Repo, 'connectionId' | 'executionHostId'> | null
  }
>(threads: T[], hiddenHostIds: ReadonlySet<ExecutionHostId>): T[] {
  if (hiddenHostIds.size === 0) {
    return threads
  }
  return threads.filter(
    (thread) =>
      !isExecutionHostHidden(
        getWorktreeExecutionHostId(
          thread.worktree,
          thread.repo ?? undefined,
          LOCAL_EXECUTION_HOST_ID
        ),
        hiddenHostIds
      )
  )
}

/** Drop repos whose explicit execution host is hidden. */
export function filterReposForHiddenHosts<T extends Pick<Repo, 'connectionId' | 'executionHostId'>>(
  repos: readonly T[],
  hiddenHostIds: ReadonlySet<ExecutionHostId>
): T[] {
  if (hiddenHostIds.size === 0) {
    return [...repos]
  }
  return repos.filter((repo) => !isExecutionHostHidden(getRepoExecutionHostId(repo), hiddenHostIds))
}

/** Drop project groups whose explicit execution host is hidden. */
export function filterProjectGroupsForHiddenHosts(
  projectGroups: readonly ProjectGroup[],
  hiddenHostIds: ReadonlySet<ExecutionHostId>
): readonly ProjectGroup[] {
  if (hiddenHostIds.size === 0) {
    return projectGroups
  }
  return projectGroups.filter(
    (group) => !isExecutionHostHidden(getRepoExecutionHostId(group), hiddenHostIds)
  )
}

/** Drop host option rows belonging to hidden remote hosts, preserving array identity when empty. */
export function filterHostOptionsForHiddenHosts<T extends { id: ExecutionHostId }>(
  hosts: T[],
  hiddenHostIds: ReadonlySet<ExecutionHostId>
): T[] {
  return hiddenHostIds.size > 0
    ? hosts.filter((host) => !isExecutionHostHidden(host.id, hiddenHostIds))
    : hosts
}

/** Drop bots belonging to hidden remote hosts, preserving array identity when empty. */
export function filterBotsForHiddenHosts<T extends { hostId: ExecutionHostId }>(
  bots: readonly T[],
  hiddenHostIds: ReadonlySet<ExecutionHostId>
): readonly T[] {
  return hiddenHostIds.size > 0
    ? bots.filter((bot) => !isExecutionHostHidden(bot.hostId, hiddenHostIds))
    : bots
}

/** Drop worktree rows whose owning host is hidden. */
export function filterWorktreesForHiddenHosts<T extends Pick<Worktree, 'repoId' | 'hostId'>>(
  worktrees: readonly T[],
  reposOf: (repoId: string) => readonly Pick<Repo, 'connectionId' | 'executionHostId'>[],
  hiddenHostIds: ReadonlySet<ExecutionHostId>
): T[] {
  if (hiddenHostIds.size === 0) {
    return [...worktrees]
  }
  return worktrees.filter(
    (worktree) =>
      !isExecutionHostHidden(
        getWorktreeExecutionHostId(worktree, reposOf(worktree.repoId)[0]),
        hiddenHostIds
      )
  )
}

/** Drop folder workspaces whose owning host (or group host) is hidden. */
export function filterFolderWorkspacesForHiddenHosts(
  folderWorkspaces: readonly FolderWorkspace[],
  projectGroups: readonly ProjectGroup[],
  hiddenHostIds: ReadonlySet<ExecutionHostId>
): readonly FolderWorkspace[] {
  if (hiddenHostIds.size === 0) {
    return folderWorkspaces
  }
  const groupsById = new Map(projectGroups.map((group) => [group.id, group]))
  return folderWorkspaces.filter((folder) => {
    const group = groupsById.get(folder.projectGroupId)
    const hostId =
      folder.connectionId || folder.executionHostId
        ? getRepoExecutionHostId(folder)
        : group
          ? getRepoExecutionHostId(group)
          : LOCAL_EXECUTION_HOST_ID
    return !isExecutionHostHidden(hostId, hiddenHostIds)
  })
}
