import type { MobileSessionGroups } from '../mobile-session-groups'

/** A chat's "Run in terminal": a new terminal runs the command once its shell is ready. */
export function nativeChatTerminalRunner(
  controller: Pick<MobileSessionGroups, 'terminalCreate'>
): (command: string, onTerminalTab?: (tabId: string, terminal?: string | null) => void) => void {
  return (command, onTerminalTab) =>
    void controller.terminalCreate.handleCreateTerminal(undefined, {
      startupCommand: command,
      startupCommandDelivery: 'shell-ready',
      terminalView: true,
      onTerminalTab
    })
}
