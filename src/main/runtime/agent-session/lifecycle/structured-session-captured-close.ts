import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { StructuredAgentSessionCloseCause } from '../../../native-chat/agent-session-wire/termination/structured-agent-session-host-lifetime'
import {
  closeFinishedBotChat,
  type FinishedBotChatCloseRuntime
} from '../../../bots/bot-finished-chat-close'
import { botOfSession } from '../../../bots/bot-session-tabs'
import {
  retireCapturedStructuredSessionSurface,
  structuredSessionSurfaceIsCurrent,
  type StructuredSessionSurface
} from './structured-agent-session-close'

/** Phone closes and cancelled creates admit the captured surface before stopping its provider. */
export async function closeCapturedStructuredSession(
  host: StructuredAgentSessionHost,
  sessionId: string,
  cause: StructuredAgentSessionCloseCause,
  surface: StructuredSessionSurface | null,
  runtime: FinishedBotChatCloseRuntime,
  options?: { watched?: boolean }
): Promise<boolean> {
  if (surface && !structuredSessionSurfaceIsCurrent(host, sessionId, surface, runtime)) {
    return false
  }
  // A bot's thread or run keeps working when its tab closes; it waits in the bot's Activity.
  const bot =
    cause === 'user-close' && runtime.bots !== undefined
      ? botOfSession(runtime.bots, sessionId, host)
      : null
  const keepRunning = bot !== null
  const result = await retireCapturedStructuredSessionSurface(
    host,
    sessionId,
    surface,
    runtime,
    keepRunning
  )
  if (
    surface &&
    !structuredSessionSurfaceIsCurrent(host, sessionId, surface, runtime, result.committed)
  ) {
    return false
  }
  if (!keepRunning) {
    await host.close(sessionId, cause)
  } else if (result.committed && !options?.watched) {
    await closeFinishedBotChat(runtime, bot.id, sessionId, 'user')
  }
  return result.committed
}
