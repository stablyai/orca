import type { TabContentType } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { DetectedWorktreeListResult } from '#shared/worktree/types'
import {
  selectDetectedWorktreesByRepo,
  selectWorktreesByRepo
} from '../workspaces/catalog/workspace-record-fields'
import { worktreeBelongsToHost } from './repo-host-identity'

type HostScopedWorktreeRef = { id: string; hostId?: string }

type RepoWorktreeCatalog = {
  worktreesByRepo: Readonly<Record<string, readonly HostScopedWorktreeRef[] | undefined>>
  detectedWorktreesByRepo: Readonly<
    Record<
      string,
      | ({ worktrees: readonly HostScopedWorktreeRef[] } & Pick<
          DetectedWorktreeListResult,
          'keptWorktreeIds' | 'keptWorktreeIdsByHost'
        >)
      | undefined
    >
  >
}

export function getKnownRepoWorktreeIds(
  state: RepoWorktreeCatalog,
  projectId: string,
  hostId?: ExecutionHostId
): string[] {
  const ids = new Set<string>()
  for (const worktree of selectWorktreesByRepo(state)[projectId] ?? []) {
    if (!hostId || worktreeBelongsToHost(worktree, hostId)) {
      ids.add(worktree.id)
    }
  }
  const detected = selectDetectedWorktreesByRepo(state)[projectId]
  const kept = hostId ? detected?.keptWorktreeIdsByHost?.[hostId] : detected?.keptWorktreeIds
  kept?.forEach((id) => ids.add(id))
  for (const worktree of detected?.worktrees ?? []) {
    if (!hostId || worktreeBelongsToHost(worktree, hostId)) {
      ids.add(worktree.id)
    }
  }
  return [...ids]
}

type OpenTerminalTabs = {
  tabsByWorktree: Readonly<Record<string, readonly { id: string }[] | undefined>>
  ptyIdsByTabId: Readonly<Record<string, readonly string[] | undefined>>
}

/** Terminal tabs that removing this project's host row will close. */
export function countOpenRepoTerminalTabs(
  state: RepoWorktreeCatalog & OpenTerminalTabs,
  projectId: string,
  hostId: ExecutionHostId
): number {
  return countOpenTerminalTabs(state, getKnownRepoWorktreeIds(state, projectId, hostId))
}

export function countOpenTerminalTabs(
  state: OpenTerminalTabs,
  workspaceIds: readonly string[]
): number {
  let count = 0
  for (const worktreeId of workspaceIds) {
    for (const tab of state.tabsByWorktree[worktreeId] ?? []) {
      if ((state.ptyIdsByTabId[tab.id]?.length ?? 0) > 0) {
        count += 1
      }
    }
  }
  return count
}

/** Chat tabs that removing this project's host row will close. */
export function countOpenRepoChatTabs(
  state: RepoWorktreeCatalog & {
    unifiedTabsByWorktree: Readonly<
      Record<string, readonly { contentType: TabContentType }[] | undefined>
    >
  },
  projectId: string,
  hostId: ExecutionHostId
): number {
  return getKnownRepoWorktreeIds(state, projectId, hostId)
    .flatMap((worktreeId) => state.unifiedTabsByWorktree[worktreeId] ?? [])
    .filter((tab) => tab.contentType === 'agent-session').length
}
