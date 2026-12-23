import { toast } from 'sonner'
import { isBotChatTab } from '@/components/bots/bot-workspace'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import type { WindowWorkspaceRef } from '../../../../../shared/window-ownership/window-claims'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { getResolvedExecutionHostIdForWorktree } from './resolved-worktree-execution-host'
import { currentWindowKind, workspaceRefForRenderer } from './window-ownership-client'
import { moveTabToNewWindow } from './tab-window-moves'

export type ActiveTabMoveTarget = {
  readonly ref: WindowWorkspaceRef
  readonly tabId: string
}

export type ActiveWorkspaceViewOverride = {
  readonly activeView?: AppState['activeView']
  readonly activeWorktreeId?: AppState['activeWorktreeId']
}

export function resolveActiveTabToMoveToNewWindow(
  override?: ActiveWorkspaceViewOverride
): ActiveTabMoveTarget | null {
  const state = useAppStore.getState()
  const activeView = override?.activeView ?? state.activeView
  const worktreeId =
    override && override.activeWorktreeId !== undefined
      ? override.activeWorktreeId
      : state.activeWorktreeId
  if (activeView !== 'terminal' || !worktreeId || worktreeId === FLOATING_TERMINAL_WORKTREE_ID) {
    return null
  }
  const groupId = state.activeGroupIdByWorktree[worktreeId]
  const tabId = (state.groupsByWorktree[worktreeId] ?? []).find(
    (group) => group.id === groupId
  )?.activeTabId
  const hostId = getResolvedExecutionHostIdForWorktree(state, worktreeId)
  const activeTab = tabId
    ? (state.unifiedTabsByWorktree[worktreeId] ?? []).find((tab) => tab.id === tabId)
    : undefined
  // The only tab of a tab window already has a window of its own; a locked bot Home tab never pops out alone (B7).
  const isLastInTabWindow =
    currentWindowKind() === 'tab' && (state.unifiedTabsByWorktree[worktreeId]?.length ?? 0) <= 1
  if (!tabId || !hostId || isLastInTabWindow || (activeTab && isBotChatTab(activeTab, state))) {
    return null
  }
  return { ref: workspaceRefForRenderer(worktreeId, hostId), tabId }
}

/** Window menu > Move Tab to New Window: pops out the focused group's active tab. */
export function moveActiveTabToNewWindow(override?: ActiveWorkspaceViewOverride): boolean {
  const target = resolveActiveTabToMoveToNewWindow(override)
  if (!target) {
    return false
  }
  void moveTabToNewWindow(target.ref, target.tabId)
    .then((result) => {
      if (!result.ok && result.code !== 'commit_failed') {
        toast.error(
          result.code === 'host_outdated'
            ? translate(
                'tabWindow.hostOutdated',
                'Update Orca on this workspace’s server to move its tabs between windows.'
              )
            : translate('tabWindow.failed', 'Could not move to that window.')
        )
      }
    })
    .catch(() => {
      toast.error(translate('tabWindow.failed', 'Could not move to that window.'))
    })
  return true
}
