import {
  holdPaneForNewerDaemon,
  type HeldPaneReopenOutcome
} from '@/store/terminals/ownership/newer-daemon-hold-state'
import { recordPtyConnectDiagnostic } from '../instrumentation/pty-connect-diagnostics'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import { holdPaneScreen, type HeldPaneSession } from './held-pane-screen'

export type NewerDaemonHoldPaneSession = HeldPaneSession &
  Pick<ConnectPanePtySession, 'buildColdRestoreAgentResumeStartup'>

/** Hold refused local restores read-only with saved output while a newer daemon may own the session; release reconnects. */
export function holdForNewerDaemon(
  session: NewerDaemonHoldPaneSession,
  sessionId: string,
  reconnect: () => Promise<HeldPaneReopenOutcome>
): void {
  recordPtyConnectDiagnostic(`pane=${session.pane.id} -> HELD FOR NEWER DAEMON ${sessionId}`)
  const screen = holdPaneScreen(session)
  const forget = holdPaneForNewerDaemon(session.cacheKey, {
    resumable: Boolean(session.buildColdRestoreAgentResumeStartup()),
    release: async () => {
      forget()
      return screen.release() ? reconnect() : { reopened: false, agentResumed: false }
    }
  })
  session.waitTeardowns.push(forget)
  screen.paintSavedScreen(sessionId)
}
