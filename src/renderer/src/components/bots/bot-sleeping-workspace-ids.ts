import type { Worktree } from '../../../../shared/worktree/types'
import { selectIsSleepingWorktree } from '@/components/sidebar/workspace-actions/sleep/use-worktree-sleep-state'

import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { WindowOwnershipLookup } from '../../../../shared/window-ownership/window-ownership-lookup'
import { getSidebarWorkspaceMarkerWindowKey } from '@/lib/workspace/ownership/window-ownership-index'

type SleepingStateInput = Parameters<typeof selectIsSleepingWorktree>[0]

export function createBotSleepingIdsSelector(
  hideSleeping: boolean,
  ordered: readonly Worktree[],
  activeLine: Worktree | undefined,
  linkedRoots: readonly Worktree[] | undefined,
  ownershipIndex: WindowOwnershipLookup,
  homeExecutionHostId: FolderWorkspace['executionHostId']
): (s: SleepingStateInput) => string {
  const linked = new Set(linkedRoots)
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
        !linked.has(worktree) &&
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
