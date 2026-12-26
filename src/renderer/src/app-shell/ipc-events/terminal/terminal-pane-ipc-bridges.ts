import { registerTerminalPaneRevealIpcBridge } from './terminal-pane-reveal-ipc-bridge'
import { registerPaneAgentRestartIpcBridge } from './pane-agent-restart-ipc-bridge'

/** Main-to-renderer requests that target one terminal pane. */
export function registerTerminalPaneIpcBridges(unsubs: (() => void)[]): void {
  registerTerminalPaneRevealIpcBridge(unsubs)
  registerPaneAgentRestartIpcBridge(unsubs)
}
