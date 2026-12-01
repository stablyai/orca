import type { PtyIncarnationId } from '../../../shared/terminal/pty/lifecycle/pty-incarnation'
import type { TerminalExitCause } from '../../../shared/terminal/pty/lifecycle/terminal-exit-cause'
import type { TerminalCompletedOutput } from '../../../shared/terminal/pty/launch/terminal-completed-output'

export type DaemonPtyRouterDataEvent = {
  id: string
  data: string
  sequenceChars?: number
  transformed?: boolean
  seq?: number
}

export type DaemonPtyRouterExitEvent = {
  id: string
  code: number
  incarnationId?: PtyIncarnationId
  /** Absent from a daemon predating exit causes; readers fall back to `unknown`. */
  cause?: TerminalExitCause
  completedOutput?: TerminalCompletedOutput
  /** Main ended the session to restart the daemon; the pane stays for its next process. */
  replacedByRestart?: true
  /** The session's host went away (a WSL bridge pane's distro stopped); its pane and history stay to cold-restore. */
  hostLost?: true
}
