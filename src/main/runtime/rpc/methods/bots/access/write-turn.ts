import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { Bot } from '#shared/bot-types'
import type { BotWriteTurn } from '../../../../../bots/access/bot-owner-writes'
import { botOfSession } from '../../../../../bots/chats/bot-session-tabs'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { readBotTurn } from '../../orchestration/messaging/bot-recipient'

/** The calling bot's turn, for a write it makes as its owner; null outside a bot's chat. A session id
 *  names a chat only on its own host, so a paired client's names none. */
export async function readBotWriteTurn(
  runtime: OrcaRuntimeService,
  callerSessionId: string | undefined,
  pairedDeviceId: string | undefined,
  /** The turn this message is about to open, instead of the running one. */
  opening?: AgentJournalMessageItem
): Promise<(BotWriteTurn & { bot: Bot }) | null> {
  if (!callerSessionId || pairedDeviceId !== undefined || !runtime.parts.bots.records.enabled()) {
    return null
  }
  const bot = botOfSession(runtime.parts.bots.records, callerSessionId)
  if (!bot) {
    return null
  }
  const { turn, conversation } = await readBotTurn(
    runtime,
    runtime.parts.orchestration.getOrchestrationDb(),
    callerSessionId,
    opening
  )
  return { bot, turn, inConversation: conversation !== null }
}
