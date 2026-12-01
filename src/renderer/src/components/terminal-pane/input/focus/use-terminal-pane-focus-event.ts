import { useEffect } from 'react'
import { FOCUS_TERMINAL_PANE_EVENT, type FocusTerminalPaneDetail } from '@/constants/terminal'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import { handleFocusTerminalPaneDetail } from './focus-terminal-pane-event'
import { surfaceStaleAgentRow } from '../../agent-status/stale-agent-row'
import { useAppStore } from '@/store'
import { selectFloatingWorkspacePanelVisible } from '@/store/workspaces/floating/floating-workspace-panel-selector'
import { registerFloatingTerminalFocusReceiver } from './floating-terminal-focus-readiness'

export function useTerminalPaneFocusEvent({
  tabId,
  worktreeId,
  managerRef,
  floatingReady,
  scheduleFollowOutputIfNeeded,
  toggleExpandPane
}: {
  tabId: string
  worktreeId?: string
  managerRef: React.RefObject<PaneManager | null>
  floatingReady: PaneManager | null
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
    const unregister = floatingReady
      ? registerFloatingTerminalFocusReceiver(tabId, (detail) => {
          if (
            managerRef.current === floatingReady &&
            selectFloatingWorkspacePanelVisible(useAppStore.getState())
          ) {
            receive(detail)
          }
        })
      : undefined
    return () => {
      window.removeEventListener(FOCUS_TERMINAL_PANE_EVENT, onFocusPane)
      unregister?.()
    }
    // toggleExpandPane only reads refs, like the expand listener above, so it is not re-subscribed on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabId, worktreeId, managerRef, floatingReady, scheduleFollowOutputIfNeeded])
}
