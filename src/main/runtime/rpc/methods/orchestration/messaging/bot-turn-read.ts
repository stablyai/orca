import type { AutomationRunMessage } from '../../../../../../shared/automations/automation-run-message'
import { botOfSession } from '../../../../../bots/bot-session-tabs'
import { botShareAskerOf } from '../../../../../../shared/bots/bot-home-of'
import { requireStructuredHost } from '../../../../../bots/bot-chat-session'
import { readBotConversationActsFor } from '../../../../../bots/access/bot-conversation-acts-for'
import {
  readBotActingTurn,
  type BotActingTurn,
  type BotActingTurnLookups,
  type BotRequestConversation
} from '../../../../../bots/access/bot-request-asker'
import {
  readNewestBotActingTurn,
  readNewestContinuedTurn
} from '../../../../../bots/bot-acting-turn-read'
import type { BotContinuedTurn } from '../../../../../bots/bot-turn-continuation'
import type { JournalSqlReads } from '../../../../../native-chat/agent-session-journal/journal-sql-reads'
import type {
  AutomationTriggeredBy,
  BotRequestAsker
} from '../../../../../../shared/bots/bot-acts-for'
import { workspaceOfConversation } from '../../../../../bots/access/bot-stamped-askers'
import type { AgentJournalMessageItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { isOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address'
import { chatPaneKey } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { canonicalOrcaSessionId } from '../../../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { automationPlace } from './bot-automation-place'
import { readFirstMessageActsFor } from './bot-first-message-acts-for'
import { botRequestActsFor, requestIdsOfMail } from './bot-request-record'

/** What a bot's chat is doing now: who its running turn is for, and the conversation it answers.
 *  With `opening`, the turn that message is about to open, read from it alone, not the journal. */
export function readBotTurn(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  sessionId: string,
  opening?: AgentJournalMessageItem
): Promise<BotTurnRead<BotActingTurn>> {
  return readTurnOf(runtime, db, sessionId, async (lookups, reads) =>
    opening
      ? readBotActingTurn(
          [{ itemId: 'opening', revision: 1, sequence: 0, observedAt: 0, body: opening }],
          lookups,
          []
        )
      : readNewestBotActingTurn(await reads(), lookups)
  )
}

/** `readBotTurn` with what the turn continues (`readNewestContinuedTurn`). */
export function readContinuedBotTurn(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  sessionId: string
): Promise<BotTurnRead<BotContinuedTurn>> {
  return readTurnOf(runtime, db, sessionId, async (lookups, reads) =>
    readNewestContinuedTurn(await reads(), lookups)
  )
}

type BotTurnRead<T extends BotActingTurn> = {
  turn: T
  conversation: BotRequestConversation | null
  /** Whom the conversation acts for, and what started it when an automation did. */
  actsFor: BotRequestAsker[]
  triggeredBy: AutomationTriggeredBy | null
}

async function readTurnOf<T extends BotActingTurn>(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  sessionId: string,
  read: (lookups: BotActingTurnLookups, reads: () => Promise<JournalSqlReads>) => Promise<T>
): Promise<BotTurnRead<T>> {
  const target = runtime.getExternalConversationSeam()?.replyTarget(chatPaneKey(sessionId))
  const conversation: BotRequestConversation | null = target
    ? {
        source: target.key.source,
        externalId: target.key.externalId,
        ...(target.slackPlace ? { slackPlace: target.slackPlace } : {})
      }
    : null
  const workspaceId = conversation ? workspaceOfConversation(conversation) : null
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
  const turn = await read(lookups, async () => host.journalReads(sessionId))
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
    requestIdsOf: (messageId: string) => requestIdsOfMail(db, messageId),
    botRequestActsFor: (messageId: string) => botRequestActsFor(db, messageId),
    conversationActsFor: actsFor,
    automationPlace: (run?: AutomationRunMessage) =>
      automationPlace(runtime, sessionId, run, conversation),
    conversationWorkspaceId: conversation ? workspaceOfConversation(conversation) : null,
    ...people
  }
}
