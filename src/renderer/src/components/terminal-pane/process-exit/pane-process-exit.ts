import type { PtyPaneStartup } from '../pty-connection/startup/pty-pane-startup'
import type { TerminalEndedAgent } from '../agent-exit/terminal-ended-agent'

export type PaneProcessExit = {
  paneId: number
  exitCode: number
  reason: 'git-bash-console-capacity' | 'process-failed' | 'agent-terminal-ended'
  startup: PtyPaneStartup
  /** Set for 'agent-terminal-ended': the agent whose conversation the pane offers back. */
  endedAgent?: TerminalEndedAgent
}
