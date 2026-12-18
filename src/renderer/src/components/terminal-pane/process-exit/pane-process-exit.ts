import type { PtyPaneStartup } from '../pty-connection/startup/pty-pane-startup'
import type { TerminalEndedAgent } from '../agent-exit/terminal-ended-agent'

export type PaneProcessExit = {
  paneId: number
  startup: PtyPaneStartup
} & (
  | { reason: 'git-bash-console-capacity' | 'ended'; endedAgent?: undefined }
  | {
      reason: 'agent-terminal-ended'
      /** Only this path reads a real exit code, from the agent's own terminal exit. */
      exitCode: number
      /** The agent whose conversation the pane offers back. */
      endedAgent: TerminalEndedAgent
    }
)
