import { useEffect } from 'react'
import { TOGGLE_TERMINAL_PANE_EXPAND_EVENT } from '@/constants/terminal'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import { createTabWindowEventRouter } from '../../mounting/terminal-tab-window-event-router'

const registerToggleExpandHandler = createTabWindowEventRouter<{ tabId?: string }>(
  TOGGLE_TERMINAL_PANE_EXPAND_EVENT
)

export function useTerminalPaneExpandEvent({
  tabId,
  managerRef,
  toggleExpandPane
}: {
  tabId: string
  managerRef: React.RefObject<PaneManager | null>
  toggleExpandPane: (paneId: number) => void
}): void {
  useEffect(() => {
    return registerToggleExpandHandler(tabId, () => {
      const manager = managerRef.current
      if (!manager) {
        return
      }
      const panes = manager.getPanes()
      if (panes.length < 2) {
        return
      }
      const pane = manager.getActivePane() ?? panes[0]
      if (!pane) {
        return
      }
      toggleExpandPane(pane.id)
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabId])
}
