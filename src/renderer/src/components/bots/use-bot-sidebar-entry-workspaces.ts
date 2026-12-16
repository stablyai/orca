import { useMemo } from 'react'
import { useAppStore } from '@/store'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import type { Bot } from '../../../../shared/bot-types'
import type { Worktree } from '../../../../shared/worktree/types'
import { isActiveSidebarWorkspace } from '../../../../shared/sidebar-list/selection/active-workspace'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { getActiveSidebarWorkspaceId } from '../../../../shared/workspace/identity/workspace-scope'
import { useWindowOwnershipIndex } from '@/lib/workspace/ownership/window-ownership-index'
import { createBotSleepingIdsSelector } from './bot-sleeping-workspace-ids'
import { useBotWorkspaceOrder } from './use-bot-workspace-order'
import { useBotWorkerWorkspaces } from './use-bot-worker-statuses'
import { lineHoldsActive } from './bot-window-shortcut-targets'

/** Worker workspaces for one bot's sidebar entry, ordered and filtered by sleeping-worker visibility. */
export function useBotSidebarEntryWorkspaces(
  bot: Bot,
  home: FolderWorkspace,
  ignoreSleepingWorkers = false,
  linkedRoots?: readonly Worktree[]
): {
  ordered: Worktree[]
  workspaces: Worktree[]
  lineageChildrenByParentIdentity: ReadonlyMap<string, Worktree[]>
  activeLine: Worktree | undefined
} {
  // Full-page Tasks/Activity views have no open workspace line, as in AttachedWorktreeCards.
  const activeWorktreeId = useAppStoreFields(
    ['activeView', 'activeWorkspaceKey', 'activeWorktreeId'],
    (s) =>
      s.activeView === 'tasks' || s.activeView === 'activity'
        ? null
        : getActiveSidebarWorkspaceId(s.activeWorkspaceKey, s.activeWorktreeId)
  )
  const activeHostId = useAppStoreKey(
    'activeWorkspaceExecutionHostId',
    (activeWorkspaceExecutionHostId) => activeWorkspaceExecutionHostId ?? null
  )
  const { childWorktrees, lineageChildrenByParentIdentity } = useBotWorkerWorkspaces(
    bot,
    home,
    linkedRoots
  )
  const ordered = useBotWorkspaceOrder(childWorktrees)
  // The open workspace's line, or the line it is nested under, so that line stays listed too.
  const activeLine = useMemo(() => {
    const active = { worktreeId: activeWorktreeId, hostId: activeHostId }
    return activeWorktreeId
      ? ordered.find(
          (worktree) =>
            isActiveSidebarWorkspace(worktree, active) ||
            lineHoldsActive(worktree, lineageChildrenByParentIdentity, active)
        )
      : undefined
  }, [ordered, lineageChildrenByParentIdentity, activeWorktreeId, activeHostId])
  const hideSleeping = useAppStoreKey(
    'botSidebarView',
    (botSidebarView) => !ignoreSleepingWorkers && botSidebarView.hideSleepingWorkers
  )
  const ownershipIndex = useWindowOwnershipIndex()
  // Memoize against the sleep-state slices so unrelated store writes return in O(1) without allocating.
  const selectSleepingIds = useMemo(
    () =>
      createBotSleepingIdsSelector(
        hideSleeping,
        ordered,
        activeLine,
        linkedRoots,
        ownershipIndex,
        home.executionHostId
      ),
    [hideSleeping, ordered, activeLine, linkedRoots, ownershipIndex, home.executionHostId]
  )
  const sleepingIds = useAppStore(selectSleepingIds)
  const workspaces = useMemo(() => {
    if (!sleepingIds) {
      return ordered
    }
    const sleeping = new Set(sleepingIds.split('\n'))
    return ordered.filter((worktree) => !sleeping.has(worktree.id))
  }, [ordered, sleepingIds])
  return { ordered, workspaces, lineageChildrenByParentIdentity, activeLine }
}
