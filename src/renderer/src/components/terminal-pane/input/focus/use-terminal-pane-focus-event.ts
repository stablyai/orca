import { useEffect } from 'react'
import { FOCUS_TERMINAL_PANE_EVENT, type FocusTerminalPaneDetail } from '@/constants/terminal'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import { handleFocusTerminalPaneDetail } from './focus-terminal-pane-event'
import { surfaceStaleAgentRow } from '@/lib/agent-status/presentation/stale-agent-row'
import { useAppStore } from '@/store'
import { createTabWindowEventRouter } from '../../mounting/terminal-tab-window-event-router'

const registerFocusPaneHandler =
  createTabWindowEventRouter<FocusTerminalPaneDetail>(FOCUS_TERMINAL_PANE_EVENT)

export function useTerminalPaneFocusEvent({
  tabId,
  managerRef,
  scheduleFollowOutputIfNeeded,
  expandedPaneIdRef,
  toggleExpandPane,
  persistLayoutSnapshot
}: {
  tabId: string
  managerRef: React.RefObject<PaneManager | null>
  scheduleFollowOutputIfNeeded: (paneId: number) => void
  expandedPaneIdRef: React.RefObject<number | null>
  toggleExpandPane: (paneId: number) => void
  persistLayoutSnapshot: () => void
}): void {
  useEffect(() => {
    return registerFocusPaneHandler(tabId, (detail) => {
      handleFocusTerminalPaneDetail(detail, {
        tabId,
        manager: managerRef.current,
        acknowledgeAgents: (paneKeys) => useAppStore.getState().acknowledgeAgents(paneKeys),
        surfaceStaleAgentRow,
        scrollToBottomIfOutputSinceLastView: scheduleFollowOutputIfNeeded,
        expandedPaneIdRef,
        toggleExpandPane,
        persistLayoutSnapshot
      })
    })
    // The layout actions only read refs, like the expand listener above, so they are not re-subscribed on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabId, managerRef, scheduleFollowOutputIfNeeded])
}
