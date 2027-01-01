import { quickCommandHostTarget } from '@/lib/terminal/quick-commands/quick-command-host-platform'
import type { TerminalQuickCommand } from '#shared/terminal/quick-commands/terminal-quick-command-types'
import {
  buildTerminalQuickCommandInput,
  flattenTerminalQuickCommand,
  isTerminalAgentQuickCommand
} from '#shared/terminal/quick-commands/terminal-quick-commands'
import { recordTerminalUserInputForLeaf } from '../input/terminal-input-activity'
import type { PtyTransport } from '../pty-transport/pty-transport-types'

type QuickCommandPane = {
  leafId: string
  terminal: {
    focus: () => void
    modes: { bracketedPasteMode: boolean }
  }
}

type QuickCommandTransport = Pick<PtyTransport, 'sendInput' | 'getLocalSessionMetadata'>

/** A sleeping pane may still have a PTY id. Do not queue a menu command for its successor. */
export function quickCommandPty(
  transport: PtyTransport | undefined
): { ptyId: string; incarnationId: string | null } | null {
  if (
    !transport ||
    transport.isHoldingInput?.() ||
    (!transport.isConnected() && !transport.takesInput?.())
  ) {
    return null
  }
  const ptyId = transport.getPtyId()
  return ptyId ? { ptyId, incarnationId: transport.getPtyIncarnationId?.() ?? null } : null
}

export function sendTerminalQuickCommandToPane({
  command,
  worktreeId,
  pane,
  tabId,
  transport
}: {
  command: TerminalQuickCommand
  worktreeId: string
  pane: QuickCommandPane
  tabId: string
  transport: QuickCommandTransport | null | undefined
}): boolean {
  if (isTerminalAgentQuickCommand(command)) {
    return false
  }
  if (!transport) {
    return false
  }

  const { hostPlatform, shellFamily } = quickCommandHostTarget(worktreeId, {
    tabId,
    liveShellOverride: transport.getLocalSessionMetadata?.()?.shellOverride
  })
  const sent = transport.sendInput(
    buildTerminalQuickCommandInput(
      flattenTerminalQuickCommand(
        command,
        hostPlatform,
        shellFamily,
        pane.terminal.modes.bracketedPasteMode
      )
    ),
    'driving'
  )
  if (sent) {
    recordTerminalUserInputForLeaf(tabId, pane.leafId)
    pane.terminal.focus()
  }
  return sent
}
