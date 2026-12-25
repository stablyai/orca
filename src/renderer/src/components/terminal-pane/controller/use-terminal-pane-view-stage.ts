import type { TerminalPaneGroups } from './terminal-pane-groups'
import { useTerminalPaneContextActions } from './use-terminal-pane-context-actions'
import { useTerminalPaneMobileActions } from './use-terminal-pane-mobile-actions'
import { useTerminalPaneProjection } from './use-terminal-pane-projection'

export function useTerminalPaneViewStage(
  groups: Pick<
    TerminalPaneGroups,
    | 'tabSurface'
    | 'paneHost'
    | 'expansion'
    | 'sshReconnect'
    | 'dialogs'
    | 'errors'
    | 'titles'
    | 'rename'
    | 'savedTab'
    | 'chat'
    | 'config'
    | 'launch'
    | 'quickCommands'
    | 'preferences'
    | 'persistence'
    | 'titleActions'
    | 'expandActions'
    | 'closeActions'
    | 'mount'
  >
) {
  const { renameActions, paneMenu } = useTerminalPaneContextActions(groups)
  const paneActions = useTerminalPaneMobileActions(groups)
  const { appearance, activeView, chatView } = useTerminalPaneProjection({ ...groups, paneMenu })
  return { renameActions, paneMenu, paneActions, appearance, activeView, chatView }
}
