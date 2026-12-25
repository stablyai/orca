import type { ChatAgentWatchdog } from './chat-agent-watchdog'
import type { ChatAgentWatchdogPane } from './chat-agent-watchdog-types'
import type { PaneAgentRestartRefusal } from '../../../../shared/native-chat/agent-presence/pane-agent-restart-contract'

/** A client's Resume or Start fresh is for the agent its chat found gone. After a fresh read, the returned check runs
 *  inside the stop's own guard: a suspended agent, or one running the named session (any, for Start fresh), is kept. */
export async function chatAgentClientRestartCheck(
  watchdog: ChatAgentWatchdog | null,
  pane: ChatAgentWatchdogPane | null,
  sessionId: string | null
): Promise<() => PaneAgentRestartRefusal | null> {
  if (!watchdog || !pane) {
    return () => null
  }
  await watchdog.confirmGone(pane).catch(() => false)
  return () => {
    if (watchdog.finishes.isSuspended(pane.ptyId)) {
      return 'suspended'
    }
    const record = watchdog.recordOf(pane.paneKey)
    const running = record?.state.phase === 'running' && record.seenPtyId === pane.ptyId
    return running && (!sessionId || record.state.sessionId === sessionId) ? 'failed' : null
  }
}
