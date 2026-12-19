import { registerTerminalPresentationIpcBridge } from './terminal-presentation-ipc-bridge'
import { registerTerminalTabMountIpcBridge } from './terminal-tab-mount-ipc-bridge'
import { registerPtySourceDisownedIpcBridge } from './pty-source-disowned-ipc-bridge'
import { registerTerminalRequestIpcBridge } from './terminal-request-ipc-bridge'
import { registerAgentLaunchTabIpcBridge } from '../../../lib/agent-session/launch/pane/agent-launch-tab-ipc-bridge'
import { registerTerminalPaneRevealIpcBridge } from './terminal-pane-reveal-ipc-bridge'
import { registerPaneAgentRestartIpcBridge } from './pane-agent-restart-ipc-bridge'
import { registerTerminalUiRoutingIpcBridge } from './terminal-ui-routing-ipc-bridge'

export function registerTerminalIpcBridges(unsubs: (() => void)[]): void {
  registerTerminalPresentationIpcBridge(unsubs)
  registerTerminalTabMountIpcBridge(unsubs)
  registerTerminalRequestIpcBridge(unsubs)
  registerAgentLaunchTabIpcBridge(unsubs)
  registerPtySourceDisownedIpcBridge(unsubs)
  registerTerminalUiRoutingIpcBridge(unsubs)
  registerTerminalPaneRevealIpcBridge(unsubs)
  registerPaneAgentRestartIpcBridge(unsubs)
}
