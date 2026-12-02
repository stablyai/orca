import { useEffect } from 'react'
import { FOCUS_TERMINAL_PANE_EVENT, type FocusTerminalPaneDetail } from '@/constants/terminal'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import { handleFocusTerminalPaneDetail } from './focus-terminal-pane-event'
import { surfaceStaleAgentRow } from '../../agent-status/stale-agent-row'
import { useAppStore } from '@/store'
import { selectFloatingWorkspacePanelVisible } from '@/store/workspaces/floating/floating-workspace-panel-selector'
import { registerActivityTerminalFocusReceiver } from './activity-terminal-focus-readiness'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../../shared/workspace/identity/floating-workspace-id'
import { registerActivitySurfaceReadiness } from '@/lib/workspace/activation/activity-surface-reveal'

export function useTerminalPaneFocusEvent({
  tabId,
  worktreeId,
  managerRef,
  readyManager,
  scheduleFollowOutputIfNeeded,
  toggleExpandPane
}: {
  tabId: string
  worktreeId?: string
  managerRef: React.RefObject<PaneManager | null>
  readyManager: PaneManager | null
  scheduleFollowOutputIfNeeded: (paneId: number) => void
  toggleExpandPane: (paneId: number) => void
}): void {
  useEffect(() => {
    const receive = (detail: FocusTerminalPaneDetail | undefined): void => {
      if (detail?.worktreeId && detail.worktreeId !== worktreeId) {
        return
      }
      handleFocusTerminalPaneDetail(detail, {
        tabId,
        manager: managerRef.current,
        acknowledgeAgents: (paneKeys) => useAppStore.getState().acknowledgeAgents(paneKeys),
        surfaceStaleAgentRow,
        scrollToBottomIfOutputSinceLastView: scheduleFollowOutputIfNeeded,
        expandedLeafId: useAppStore.getState().terminalLayoutsByTabId[tabId]?.expandedLeafId,
        toggleExpandPane
      })
    }
    const onFocusPane = (event: Event): void =>
      receive((event as CustomEvent<FocusTerminalPaneDetail | undefined>).detail)
    window.addEventListener(FOCUS_TERMINAL_PANE_EVENT, onFocusPane)
    const surface = worktreeId === FLOATING_TERMINAL_WORKTREE_ID ? 'floating' : 'main'
    const unregisterReadiness =
      readyManager && worktreeId
        ? registerActivitySurfaceReadiness(surface, tabId, worktreeId)
        : undefined
    const unregister =
      readyManager && worktreeId
        ? registerActivityTerminalFocusReceiver(worktreeId, tabId, (detail) => {
            if (
              managerRef.current === readyManager &&
              (worktreeId !== FLOATING_TERMINAL_WORKTREE_ID ||
                selectFloatingWorkspacePanelVisible(useAppStore.getState()))
            ) {
              receive(detail)
            }
          })
        : undefined
    return () => {
      window.removeEventListener(FOCUS_TERMINAL_PANE_EVENT, onFocusPane)
      unregister?.()
      unregisterReadiness?.()
    }
    // toggleExpandPane only reads refs, like the expand listener above, so it is not re-subscribed on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabId, worktreeId, managerRef, readyManager, scheduleFollowOutputIfNeeded])
}
