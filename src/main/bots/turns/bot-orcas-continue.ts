import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { isNativeChatUsageLimitContinue } from '#shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { isOrcasOwnMessage, type PersonSends } from './bot-typed-in-orca'

/** Orca's own message that goes on with the turn before it: its continue after a restart, an account
 *  move or a usage limit, and its ask for an answer that came out empty. No other message of its own
 *  does, such as a card's answer or a taken-over workspace. */
export function isOrcasContinue(
  { body, itemId }: AgentJournalRenderItem,
  sends: PersonSends
): boolean {
  return (
    body.kind === 'message' &&
    !sends(itemId) &&
    (body.connectorClaim !== undefined ||
      (isOrcasOwnMessage(body) &&
        (body.origin === 'restart-continuation' || isNativeChatUsageLimitContinue(body))))
  )
}
