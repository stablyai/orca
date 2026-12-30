import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import { useAppStoreEntry, useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { chatPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'
import { isTerminalLeafId, makePaneKey } from '#shared/workspace-layout/stable-pane-id'

/** The row keys the tab in front may be listed under: its pane, and its terminal's launch row. */
export function useFrontThreadKeys(watching: boolean): { pane?: string; launch?: string } {
  const front = useAppStoreFieldsWhen(
    watching,
    [
      'activeView',
      'activeWorkspaceKey',
      'activeWorktreeId',
      'activeGroupIdByWorktree',
      'groupsByWorktree',
      'unifiedTabsByWorktree'
    ],
    selectFrontTab,
    null
  )
  const terminalId = front?.contentType === 'terminal' ? front.entityId : null
  const leaf = useAppStoreEntry(
    'terminalLayoutsByTabId',
    terminalId,
    (layout) => layout?.activeLeafId
  )
  if (front?.contentType === 'agent-session') {
    return { pane: chatPaneKey(front.entityId) }
  }
  if (!terminalId) {
    return {}
  }
  return {
    pane: leaf && isTerminalLeafId(leaf) ? makePaneKey(terminalId, leaf) : undefined,
    launch: `launch-${terminalId}`
  }
}
