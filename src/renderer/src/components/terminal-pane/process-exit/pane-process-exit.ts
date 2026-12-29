import type { PtyPaneStartup } from '../pty-connection/startup/pty-pane-startup'
import type { TerminalEndedAgent } from '../agent-exit/terminal-ended-agent'

export type PaneProcessExit = {
  paneId: number
  startup: PtyPaneStartup
  /** The PTY whose input closed, or that ended with its host; its exit retires the card. */
  ptyId?: string
  /** Kept instead of removed: each refused write reports closed input again. */
  dismissed?: true
  /** Restarts from the saved session instead of with an empty shell. */
  reopen?: () => void
} & (
  | {
      /** `input-closed`: the program may still run, but it takes no more input. */
      reason: 'git-bash-console-capacity' | 'ended' | 'input-closed'
      endedAgent?: undefined
    }
  | {
      reason: 'agent-terminal-ended'
      /** Only this path reads a real exit code, from the agent's own terminal exit. */
      exitCode: number
      /** The agent whose conversation the pane offers back. */
      endedAgent: TerminalEndedAgent
    }
)
