// Who a bot chat's message is from, and Orca's memory save as a bot chat sends it: what it carries
// so a stale save is never written.
import type { Bot } from '../../shared/bot-types'
import type { AgentJournalMemorySave } from '../../shared/agent-session/journal/agent-journal-bot-message-fields'
import { refuse } from '../../shared/agent-session/failures/agent-session-wire-refusals'
import type { StructuredSessionTurnOutcome } from '../runtime/orchestration/turn-delivery/send-agent-turn'
import type { AgentMessageSource } from '../../shared/agent-session/journal/agent-session-message-source'
import type { TookOverNotice } from '../../shared/native-chat/took-over-notice'

/** Who a bot chat's message is from: absent, a person; else another agent, or one of Orca's own turns. */
export type BotChatSender =
  | AgentMessageSource
  | 'bot-created'
  | 'card-answer'
  | { kind: 'took-over'; tookOver: TookOverNotice }
  | BotMemorySaveSender

export type BotMemorySaveSender = {
  kind: 'memory-save'
  memorySave: AgentJournalMemorySave
  /** The turn whose end triggered it: the chat's writer refuses it once a newer one exists. */
  afterTurnId: string
  /** Whether the bot, as loaded under its lock, still saves memory in this chat (its Home not reset
   *  away, not paused, still linked). */
  eligible: (bot: Bot) => boolean
}

/** A definite refusal: nothing was written, so the caller may free the window it reserved. */
export const BOT_MEMORY_SAVE_INELIGIBLE: StructuredSessionTurnOutcome = {
  kind: 'refused',
  refusal: refuse(
    'agent_session_operation_invalid',
    { reason: 'continuationSuperseded' },
    'This bot no longer saves memory in this chat.'
  )
}

/** The writer's precondition for a memory save: its triggering turn must still be the newest. */
export function botMemorySaveTurnFields(from: BotChatSender | undefined): {
  memorySaveAfterTurnId?: string
} {
  return typeof from === 'object' && from.kind === 'memory-save'
    ? { memorySaveAfterTurnId: from.afterTurnId }
    : {}
}

/** A memory save the bot, as loaded under its lock, no longer makes in this chat (a Home reset holds
 *  that lock; a pause or unlink since the caller looked shows in `bot`): refused, nothing written. */
export function botMemorySaveRefused(
  from: BotChatSender | undefined,
  bot: Bot,
  sessionId: string
): { sessionId: string; outcome: StructuredSessionTurnOutcome; fingerprint: string } | null {
  return typeof from === 'object' && from.kind === 'memory-save' && !from.eligible(bot)
    ? { sessionId, outcome: BOT_MEMORY_SAVE_INELIGIBLE, fingerprint: '' }
    : null
}
