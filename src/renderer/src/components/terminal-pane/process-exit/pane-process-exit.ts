import type { PtyPaneStartup } from '../pty-connection/startup/pty-pane-startup'

export type PaneProcessExit = {
  paneId: number
  reason: 'git-bash-console-capacity' | 'ended'
  startup: PtyPaneStartup
}
