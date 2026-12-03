// Closing a chat tab, as its close button does: the agent stops, the tab goes, history stays.
// `orca chat close` and automation run sessions take this same path.
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { runsForBot } from '../../../bots/bot-session-tabs'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { noteStructuredAgentSessionClose } from '../../rpc/methods/structured-sessions/creation/structured-agent-session-close-before-create'
import {
  captureStructuredSessionSurface,
  retireCapturedStructuredSessionSurface
} from './structured-agent-session-close'

/** Only provider and in-memory state close; the record and journal stay for a later reopen. A
 *  bot's thread or run keeps working without its tab and waits in the bot's Activity. False when
 *  the tab was replaced before it could go. */
export async function closeChatTab(
  runtime: OrcaRuntimeService,
  sessionId: string,
  requireHost: () => StructuredAgentSessionHost
): Promise<boolean> {
  const keepRunning = runsForBot(runtime.bots, sessionId)
  // Record close before requiring host so even failed closes fence racing creates.
  if (ORCA_LAYOUT_OWNER_IS_MAIN && !keepRunning) {
    noteStructuredAgentSessionClose(
      sessionId,
      (getStructuredAgentSessionHost()?.deps.store.getConversation(sessionId) ?? null) !== null
    )
  }
  const host = requireHost()
  const surface = captureStructuredSessionSurface(host, sessionId, runtime)
  try {
    const result = await retireCapturedStructuredSessionSurface(
      host,
      sessionId,
      surface,
      runtime,
      keepRunning
    )
    if (result.error !== undefined) {
      throw result.error
    }
    return result.committed
  } finally {
    if (!keepRunning) {
      await host.close(sessionId, 'user-close')
    }
  }
}
