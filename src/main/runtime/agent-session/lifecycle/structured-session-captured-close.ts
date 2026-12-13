import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { StructuredAgentSessionCloseCause } from '../../../native-chat/agent-session-wire/termination/structured-agent-session-host-lifetime'
import { runsForBot } from '../../../bots/bot-session-tabs'
import { closeUserBotChat, type BotUserChatCloseRuntime } from '../../../bots/bot-user-chat-close'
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
  runtime: BotUserChatCloseRuntime
): Promise<boolean> {
  if (surface && !structuredSessionSurfaceIsCurrent(host, sessionId, surface, runtime)) {
    return false
  }
  if (cause === 'user-close' && runtime.bots !== undefined && runsForBot(runtime.bots, sessionId)) {
    return (await closeUserBotChat(host, sessionId, cause, surface, runtime)).committed
  }
  const result = await retireCapturedStructuredSessionSurface(host, sessionId, surface, runtime)
  if (
    surface &&
    !structuredSessionSurfaceIsCurrent(host, sessionId, surface, runtime, result.committed)
  ) {
    return false
  }
  await host.close(sessionId, cause)
  return result.committed
}
