import type { AutomationRunMessage } from '../../../../../../shared/automations/automation-run-message'
import { botOfSession } from '../../../../../bots/bot-session-tabs'
import { botShareAskerOf } from '../../../../../../shared/bots/bot-home-of'
import { BOT_ITEM_MAIL_SENDER } from '../../../../../../shared/bots/bot-item-mail-sender'
import { parseBotItemMailOwnerChange } from '../../../../../../shared/bots/bot-item-owner'
import { requireStructuredHost } from '../../../../../bots/bot-chat-session'
import { readBotConversationActsFor } from '../../../../../bots/bot-conversation-acts-for'
import {
  readBotActingTurn,
  type BotActingTurn,
  type BotActingTurnLookups,
  type BotRequestConversation
} from '../../../../../bots/bot-request-asker'
import { readNewestBotActingTurn } from '../../../../../bots/bot-acting-turn-read'
import type {
  AutomationTriggeredBy,
  BotRequestAsker
} from '../../../../../../shared/bots/bot-acts-for'
import { workspaceOf } from '../../../../../bots/bot-stamped-askers'
import type { AgentJournalMessageItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { isOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address'
import { chatPaneKey } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { canonicalOrcaSessionId } from '../../../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { automationPlace } from './bot-automation-place'
import { readFirstMessageActsFor } from './bot-first-message-acts-for'
import { botRequestActsFor } from './bot-request-record'

/** What a bot's chat is doing now: who its running turn is for, and the conversation it answers.
 *  With `opening`, the turn that message is about to open, read from it alone, not the journal. */
export async function readBotTurn(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  sessionId: string,
  opening?: AgentJournalMessageItem
): Promise<{
  turn: BotActingTurn
  conversation: BotRequestConversation | null
  /** Whom the conversation acts for, and what started it when an automation did. */
  actsFor: BotRequestAsker[]
  triggeredBy: AutomationTriggeredBy | null
}> {
  const key = runtime.getExternalConversationSeam()?.replyTarget(chatPaneKey(sessionId))?.key
  const conversation = key ? { source: key.source, externalId: key.externalId } : null
  const workspaceId = conversation ? workspaceOf(conversation.externalId) : null
  const host = await requireStructuredHost(runtime)
  const root = isOrcaSessionId(sessionId) ? canonicalOrcaSessionId(sessionId) : sessionId
  const people = botTurnPeople(runtime, sessionId)
  let recorded = readBotConversationActsFor(runtime, root)
  if (!recorded) {
    // Conversations from before Orca recorded this, and ones a person opened: their first message
    // says, and is kept as the record.
    const first = await readFirstMessageActsFor(
      db,
      host.journalReads(root),
      workspaceId,
      people.personName
    )
    if (first) {
      db.recordBotConversationActsFor(root, { actsFor: first })
      recorded = { actsFor: first }
    }
  }
  const actsFor = recorded?.actsFor ?? [{ kind: 'unknown' as const }]
  const lookups = botTurnLookups(runtime, db, sessionId, conversation, actsFor, people)
  const turn = opening
    ? readBotActingTurn(
        [{ itemId: 'opening', revision: 1, sequence: 0, observedAt: 0, body: opening }],
        lookups,
        []
      )
    : await readNewestBotActingTurn(await host.journalReads(sessionId), lookups)
  // The prompt that opened the turn names its event; a conversation an automation or request started keeps it.
  const triggeredBy = turn.triggeredBy ?? recorded?.triggeredBy ?? null
  return { turn, conversation, actsFor, triggeredBy }
}

/** The shared agent whose chat this is and its teammates' names, for who typed or was run for. */
function botTurnPeople(
  runtime: OrcaRuntimeService,
  sessionId: string
): Required<Pick<BotActingTurnLookups, 'bot' | 'personName'>> {
  const bot = botOfSession(runtime.bots, sessionId)
  return {
    bot,
    personName: (accountId) => (bot && botShareAskerOf(bot, accountId).name) ?? null
  }
}

/** How every read of this chat's turns classifies a message, against `actsFor`. */
function botTurnLookups(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  sessionId: string,
  conversation: BotRequestConversation | null,
  actsFor: BotRequestAsker[],
  people: Pick<BotActingTurnLookups, 'bot' | 'personName'>
): BotActingTurnLookups {
  return {
    isBotRequest: (messageId: string) => db.getBotRequest(messageId) !== undefined,
    botRequestActsFor: (messageId: string) => botRequestActsFor(db, messageId),
    itemMailByOwner: (messageId: string) => {
      const message = db.getMessageById(messageId)
      return (
        message?.from_handle === BOT_ITEM_MAIL_SENDER &&
        parseBotItemMailOwnerChange(message.payload)
      )
    },
    conversationActsFor: actsFor,
    automationPlace: (run?: AutomationRunMessage) =>
      automationPlace(runtime, sessionId, run, conversation),
    conversationWorkspaceId: conversation ? workspaceOf(conversation.externalId) : null,
    ...people
  }
}
