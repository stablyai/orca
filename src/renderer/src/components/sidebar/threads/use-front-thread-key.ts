import {
  isTerminalLeafId,
  makePaneKey
} from '../../../../../shared/workspace-layout/stable-pane-id'
import { chatPaneKey } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import { useAppStoreEntry, useAppStoreFieldsWhen } from '@/store/use-app-store-keys'

/** The row of the tab in front; a terminal tab may also be listed under its own ID. */
export function useFrontThreadKey(
  active: boolean,
  listedTerminalKey: (tabId: string) => string | undefined
): string | undefined {
  const front = useAppStoreFieldsWhen(
    active,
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
    return chatPaneKey(front.entityId)
  }
  if (!terminalId) {
    return undefined
  }
  return (
    listedTerminalKey(terminalId) ??
    (leaf && isTerminalLeafId(leaf) ? makePaneKey(terminalId, leaf) : undefined)
  )
}
