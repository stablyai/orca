import { useCallback } from 'react'
import { resolveGroupTabFromVisibleId } from '@/components/tab-group/workspace-model/tab-group-visible-id'
import { dispatchWorkspaceTabCommand } from '@/lib/workspace/tabs/workspace-tab-commands'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import type { FloatingWorkspaceChromeModel } from './use-floating-workspace-chrome-model'

export function useFloatingTerminalCloseActions(
  groupTabs: FloatingWorkspaceChromeModel['groupTabs']
) {
  const closeFloatingItemConfirmed = useCallback(
    (visibleId: string, options?: { guestOwned?: boolean }) => {
      const tabId = resolveGroupTabFromVisibleId(groupTabs, visibleId)?.id
      if (tabId) {
        dispatchWorkspaceTabCommand({
          type: 'close',
          target: { kind: 'tab', worktreeId: FLOATING_TERMINAL_WORKTREE_ID, tabId },
          floatingPanelGuestOwned: options?.guestOwned === true
        })
      }
    },
    [groupTabs]
  )
  return { closeFloatingItemConfirmed }
}

export type FloatingTerminalCloseActions = ReturnType<typeof useFloatingTerminalCloseActions>
