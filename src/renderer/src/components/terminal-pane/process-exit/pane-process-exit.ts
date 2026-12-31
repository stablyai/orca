import type { PtyPaneStartup } from '../pty-connection/startup/pty-pane-startup'

export type PaneProcessExit = {
  paneId: number
  /** `input-closed`: the program may still run, but it takes no more input. */
  reason: 'git-bash-console-capacity' | 'ended' | 'input-closed'
  startup: PtyPaneStartup
  /** The PTY whose input closed, or that ended with its host; its exit retires the card. */
  ptyId?: string
  /** Kept instead of removed: each refused write reports closed input again. */
  dismissed?: true
  /** Restarts from the saved session instead of with an empty shell. */
  reopen?: () => void
}
