// Closing a chat tab, as its close button does: the agent stops, the tab goes, history stays.
// The close RPC and automation run sessions take this same path.
import { runsForBot } from '../../../bots/bot-session-tabs'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { TabPerson } from '../../../bots/team-share/teammate-rules'
import { noteStructuredAgentSessionClose } from '../../rpc/methods/structured-sessions/creation/structured-agent-session-close-before-create'
import {
  captureStructuredSessionSurface,
  retireCapturedStructuredSessionSurface
} from './structured-agent-session-close'

/** `onlyIfClosed`: an automatic close stops the agent only once its tab went, so a tab a person
 *  reopened or moved meanwhile keeps a running agent; once its tab went it counts as closed even if
 *  the stop fails, left to the chat's own idle stop. `keepAgent`: asked as the tab goes, where
 *  true keeps the tab, and again once it went, where true leaves the agent running (a person used
 *  the chat while the tab was hidden). `person`: whose close it is; a teammate's in their own Home
 *  closes their tab only. */
export type ChatTabCloseOptions = {
  onlyIfClosed?: boolean
  keepAgent?: () => boolean
  person?: TabPerson
}

/** Only provider and in-memory state close; the record and journal stay for a later reopen. A
 *  bot's thread or run keeps working without its tab and waits in the bot's Activity. False when
 *  the tab was replaced before it could go. */
export async function closeChatTab(
  runtime: OrcaRuntimeService,
  sessionId: string,
  requireHost: () => StructuredAgentSessionHost,
  options: ChatTabCloseOptions = {}
): Promise<boolean> {
  const keepRunning = runsForBot(runtime.bots, sessionId)
  const onlyIfClosed = options.onlyIfClosed === true
  // Record close before requiring host so even failed closes fence racing creates.
  if (!keepRunning && !onlyIfClosed) {
    noteStructuredAgentSessionClose(
      sessionId,
      (getStructuredAgentSessionHost()?.deps.store.getConversation(sessionId) ?? null) !== null
    )
  }
  const host = requireHost()
  if (
    options.person !== undefined &&
    !(await runtime.closeChatTabs({ people: [options.person], sessionId })).hostList
  ) {
    if (!keepRunning) {
      await host.close(sessionId, 'user-close')
    }
    return true
  }
  const surface = captureStructuredSessionSurface(host, sessionId, runtime)
  let committed = false
  try {
    const result = await retireCapturedStructuredSessionSurface(
      host,
      sessionId,
      surface,
      runtime,
      keepRunning,
      false,
      options.keepAgent
    )
    committed = result.committed
    if (result.error !== undefined) {
      throw result.error
    }
    return committed
  } finally {
    if (!keepRunning && (committed || !onlyIfClosed) && !(committed && options.keepAgent?.())) {
      await host.close(sessionId, 'user-close').catch((error: unknown) => {
        if (!onlyIfClosed) {
          throw error
        }
        const scope = 'automatic-chat-close-stop'
        host.deps.logger.warn('stopping a closed chat failed', { scope, sessionId, error })
      })
    }
  }
}
