import type { TabContentType } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { DetectedWorktreeListResult } from '#shared/worktree/types'
import {
  selectDetectedWorktreesByRepo,
  selectWorktreesByRepo
} from '../workspaces/catalog/workspace-record-fields'
import { worktreeBelongsToHost } from './repo-host-identity'
import type { RemovedTwinEntityIds } from './removed-twin-entity-ids'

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

/** Open terminal tabs that removing these workspaces will close. */
export function countOpenTerminalTabs(
  state: OpenTerminalTabs,
  workspaceIds: readonly string[],
  removedTwinIds: RemovedTwinEntityIds = {}
): number {
  return [...new Set(workspaceIds)]
    .flatMap((id) =>
      closingIn(id, state.tabsByWorktree[id] ?? [], ({ id: tab }) => tab, removedTwinIds)
    )
    .filter((tab) => (state.ptyIdsByTabId[tab.id]?.length ?? 0) > 0).length
}

/** Chat tabs that removing these workspaces will close. */
export function countOpenChatTabs(
  state: {
    unifiedTabsByWorktree: Readonly<
      Record<string, readonly { contentType: TabContentType; entityId: string }[] | undefined>
    >
  },
  workspaceIds: readonly string[],
  removedTwinIds: RemovedTwinEntityIds = {}
): number {
  return [...new Set(workspaceIds)]
    .flatMap((id) =>
      closingIn(id, state.unifiedTabsByWorktree[id] ?? [], (tab) => tab.entityId, removedTwinIds)
    )
    .filter((tab) => tab.contentType === 'agent-session').length
}

function closingIn<T>(
  workspaceId: string,
  tabs: readonly T[],
  entityIdOf: (tab: T) => string,
  removedTwinIds: RemovedTwinEntityIds
): readonly T[] {
  const only = removedTwinIds[workspaceId]
  return only ? tabs.filter((tab) => only.includes(entityIdOf(tab))) : tabs
}
