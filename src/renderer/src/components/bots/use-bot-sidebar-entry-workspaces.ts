import { useMemo } from 'react'
import { useAppStore } from '@/store'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import type { Bot } from '../../../../shared/bot-types'
import type { Worktree } from '../../../../shared/worktree/types'
import { isActiveSidebarWorkspace } from '../../../../shared/sidebar-list/selection/active-workspace'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { getActiveSidebarWorkspaceId } from '../../../../shared/workspace/identity/workspace-scope'
import {
  getSidebarWorkspaceMarkerWindowKey,
  useWindowOwnershipIndex
} from '@/lib/workspace/ownership/window-ownership-index'
import { selectIsSleepingWorktree } from '@/components/sidebar/workspace-actions/sleep/use-worktree-sleep-state'
import { useBotWorkspaceOrder } from './use-bot-workspace-order'
import { useBotWorkerWorkspaces } from './use-bot-worker-statuses'
import { lineHoldsActive } from './bot-window-shortcut-targets'

type SleepingStateInput = Parameters<typeof selectIsSleepingWorktree>[0]

function createSleepingIdsSelector(
  hideSleeping: boolean,
  ordered: readonly Worktree[],
  activeLine: Worktree | undefined,
  ownershipIndex: ReturnType<typeof useWindowOwnershipIndex>,
  homeExecutionHostId: FolderWorkspace['executionHostId']
): (s: SleepingStateInput) => string {
  let prevUnified: unknown
  let prevSleptAt: unknown
  let prevTabs: unknown
  let prevPtys: unknown
  let prevBrowser: unknown
  let prevStatus: unknown
  let prevEpoch: number | undefined
  let cached = ''
  return (s: SleepingStateInput): string => {
    if (!hideSleeping) {
      return ''
    }
    if (
      s.unifiedTabsByWorktree === prevUnified &&
      s.structuredChatSleptAtByPaneKey === prevSleptAt &&
      s.tabsByWorktree === prevTabs &&
      s.ptyIdsByTabId === prevPtys &&
      s.browserTabsByWorktree === prevBrowser &&
      s.agentStatusEpoch === prevEpoch &&
      s.agentStatusByPaneKey === prevStatus
    ) {
      return cached
    }
    prevUnified = s.unifiedTabsByWorktree
    prevSleptAt = s.structuredChatSleptAtByPaneKey
    prevTabs = s.tabsByWorktree
    prevPtys = s.ptyIdsByTabId
    prevBrowser = s.browserTabsByWorktree
    prevStatus = s.agentStatusByPaneKey
    prevEpoch = s.agentStatusEpoch
    let result = ''
    for (const worktree of ordered) {
      if (
        worktree !== activeLine &&
        getSidebarWorkspaceMarkerWindowKey(
          worktree.id,
          worktree.hostId ?? homeExecutionHostId,
          ownershipIndex
        ) === null &&
        selectIsSleepingWorktree(s, worktree.id)
      ) {
        result = result ? `${result}\n${worktree.id}` : worktree.id
      }
    }
    cached = result
    return cached
  }
}

/** Worker workspaces for one bot's sidebar entry, ordered and filtered by sleeping-worker visibility. */
export function useBotSidebarEntryWorkspaces(
  bot: Bot,
  home: FolderWorkspace,
  ignoreSleepingWorkers = false
): {
  childWorktrees: Worktree[]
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
  const { childWorktrees, lineageChildrenByParentIdentity } = useBotWorkerWorkspaces(bot, home)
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
      createSleepingIdsSelector(
        hideSleeping,
        ordered,
        activeLine,
        ownershipIndex,
        home.executionHostId
      ),
    [hideSleeping, ordered, activeLine, ownershipIndex, home.executionHostId]
  )
  const sleepingIds = useAppStore(selectSleepingIds)
  const workspaces = useMemo(() => {
    if (!sleepingIds) {
      return ordered
    }
    const sleeping = new Set(sleepingIds.split('\n'))
    return ordered.filter((worktree) => !sleeping.has(worktree.id))
  }, [ordered, sleepingIds])
  return { childWorktrees, ordered, workspaces, lineageChildrenByParentIdentity, activeLine }
}
