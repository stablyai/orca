import { getPtyIdForPaneKey } from '../../ipc/pty/pane/key-state'
import {
  pinnedClaudeAccountIdForPane,
  type PinnedClaudePaneLookup
} from '../../claude-accounts/pinned-claude-pane-account'
import { mainProcessState as state } from '../main-process-state'

const pinnedPaneLookup: PinnedClaudePaneLookup = {
  getLivePtyIdForPaneKey: getPtyIdForPaneKey,
  getPersistedTerminalLayouts: () => state.store?.getWorkspaceSession().terminalLayoutsByTabId
}

export function mainWindowPinnedClaudeAccountId(row: {
  paneKey: string
  connectionId?: string | null
}): string | undefined {
  return pinnedClaudeAccountIdForPane(row, pinnedPaneLookup)
}
