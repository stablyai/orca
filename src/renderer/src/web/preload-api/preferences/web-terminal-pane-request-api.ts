import { noopUnsubscribe } from '../web-storage'

/** Desktop main asks its own renderer about panes; paired web never receives these requests. */
export const WEB_TERMINAL_PANE_REQUEST_API = {
  onRevealTerminalPane: () => noopUnsubscribe,
  replyTerminalPaneReveal: () => {},
  onRequestPaneAgentRestart: () => noopUnsubscribe,
  replyPaneAgentRestart: () => {},
  onApplyAgentPaneActivity: () => noopUnsubscribe,
  replyAgentPaneActivity: () => {}
}
