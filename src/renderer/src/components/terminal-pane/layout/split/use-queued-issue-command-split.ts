import { useState } from 'react'
import { useAppStore } from '../../../../store/index'
import type { TerminalPaneGroups } from '../../controller/terminal-pane-groups'

export function useQueuedIssueCommandSplit({ tabSurface }: Pick<TerminalPaneGroups, 'tabSurface'>) {
  const { tabId } = tabSurface
  const [issueCommandSplit] = useState(
    () => useAppStore.getState().pendingIssueCommandSplitByTabId[tabId]
  )
  return { issueCommandSplit }
}
