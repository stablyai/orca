import type { PtyIncarnationId } from '#shared/terminal/pty/lifecycle/pty-incarnation'
import type { TerminalExitCause } from '#shared/terminal/pty/lifecycle/terminal-exit-cause'

export type DaemonPtyRouterDataEvent = {
  id: string
  data: string
  sequenceChars?: number
  transformed?: boolean
  consumedColorQuery?: true
  seq?: number
}

export type DaemonPtyRouterExitEvent = {
  id: string
  code: number
  incarnationId?: PtyIncarnationId
  /** Absent from a daemon predating exit causes; readers fall back to `unknown`. */
  cause?: TerminalExitCause
  /** Main ended the session to restart the daemon; the pane stays for its next process. */
  replacedByRestart?: true
  /** The session's host went away (a WSL bridge pane's distro stopped); its pane and history stay to cold-restore. */
  hostLost?: true
  /** With `hostLost`: this whole host is going down, so nothing should respawn the session now. */
  hostStopping?: true
}
