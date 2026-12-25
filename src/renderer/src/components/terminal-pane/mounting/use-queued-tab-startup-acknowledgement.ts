import { useCallback } from 'react'
import type { TerminalPaneGroups } from '../controller/terminal-pane-groups'

export function useQueuedTabStartupAcknowledgement({
  tabSurface,
  storeActions,
  launch
}: Pick<TerminalPaneGroups, 'tabSurface' | 'storeActions' | 'launch'>) {
  const { tabId } = tabSurface
  const { consumeTabStartupCommand } = storeActions
  const { startup } = launch
  const settleTabStartupCommand = useCallback(() => {
    if (startup) {
      consumeTabStartupCommand(tabId, startup)
    }
  }, [consumeTabStartupCommand, startup, tabId])
  return { settleTabStartupCommand }
}
