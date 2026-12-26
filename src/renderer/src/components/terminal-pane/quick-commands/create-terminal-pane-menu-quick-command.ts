import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import type { TerminalQuickCommand } from '../../../../../shared/terminal/quick-commands/terminal-quick-command-types'
import { isTerminalAgentQuickCommand } from '../../../../../shared/terminal/quick-commands/terminal-quick-commands'
import { sendTerminalQuickCommandToPane } from './terminal-quick-command-dispatch'
import { quickCommandHostTarget } from '@/lib/terminal/quick-commands/quick-command-host-platform'
import { REMOTE_RUNTIME_PTY_HONOURS_TAB_SHELL_OVERRIDE } from '../pty-transport/remote-runtime/remote-runtime-pty-shell'
import { runQuickCommandInNewTab } from '@/lib/terminal/quick-commands/run-quick-command-in-new-tab'
import type { UseTerminalPaneContextMenuDeps } from '../context-menu/terminal-pane-context-menu-types'

export function createTerminalPaneMenuQuickCommand({
  paneTransportsRef,
  tabId,
  worktreeId,
  groupId,
  resolveMenuPane
}: Pick<
  UseTerminalPaneContextMenuDeps,
  'paneTransportsRef' | 'tabId' | 'worktreeId' | 'groupId'
> & { resolveMenuPane: () => ManagedPane | null }) {
  const onQuickCommand = (command: TerminalQuickCommand, historyId: string): void => {
    if (isTerminalAgentQuickCommand(command)) {
      runQuickCommandInNewTab({ command, worktreeId, groupId, historyId })
      return
    }

    const pane = resolveMenuPane()
    if (!pane) {
      return
    }
    const transport = paneTransportsRef.current.get(pane.id)
    const hostTarget = quickCommandHostTarget(worktreeId, {
      tabId,
      liveShellOverride: transport?.getLocalSessionMetadata?.()?.shellOverride,
      honoursRemoteTabShellOverride: REMOTE_RUNTIME_PTY_HONOURS_TAB_SHELL_OVERRIDE
    })
    sendTerminalQuickCommandToPane({
      command,
      hostPlatform: hostTarget.hostPlatform,
      shellFamily: hostTarget.shellFamily,
      pane,
      tabId,
      transport
    })
  }
  return { onQuickCommand }
}
