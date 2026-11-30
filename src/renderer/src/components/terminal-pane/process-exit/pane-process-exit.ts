import type { PtyPaneStartup } from '../pty-connection/startup/pty-pane-startup'

export type PaneProcessExit = {
  paneId: number
  exitCode: number
  /** `program-exited`: a pane that ran one program (a sign-in) instead of a shell. */
  reason: 'git-bash-console-capacity' | 'process-failed' | 'program-exited'
  startup: PtyPaneStartup
}
