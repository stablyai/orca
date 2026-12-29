import type { AutomationRunMessage } from '../../../../../../shared/automations/automation-run-message'
import { botOfSession } from '../../../../../bots/chats/bot-session-tabs'
import { botShareAskerOf } from '../../../../../../shared/bots/chats/bot-home-of'
import { requireStructuredHost } from '../../../../../bots/chats/bot-chat-session'
import { readBotConversationActsFor } from '../../../../../bots/access/bot-conversation-acts-for'
import {
  readBotActingTurn,
  type BotActingTurn,
  type BotActingTurnLookups,
  type BotRequestConversation
} from '../../../../../bots/access/bot-request-asker'
import { readNewestBotActingTurn } from '../../../../../bots/turns/bot-acting-turn-read'
import type {
  AutomationTriggeredBy,
  BotRequestAsker
} from '../../../../../../shared/bots/access/bot-acts-for'
import {
  stampedActsFor,
  workspaceOfConversation
} from '../../../../../bots/access/bot-stamped-askers'
import type { AgentJournalMessageItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { isOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address'
import { chatPaneKey } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { canonicalOrcaSessionId } from '../../../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { automationPlace } from './bot-automation-place'
import { readFirstMessageActsFor } from './bot-first-message-acts-for'
import { botRequestActsFor, requestIdsOfMail, workerMailIsFor } from './bot-request-record'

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
  const target = runtime.parts.bots
    .getExternalConversationSeam()
    ?.replyTarget(chatPaneKey(sessionId))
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
      db.botConversationActsFor.recordBotConversationActsFor(root, { actsFor: first })
      recorded = { actsFor: first }
    }
  }
  // A chat started as a worker works for whom that was last for, not whose list it is in.
  const worksFor = people.bot && db.dispatchBriefs.workerChatStamp(root)
  const actsFor = worksFor
    ? stampedActsFor(worksFor)
    : (recorded?.actsFor ?? [{ kind: 'unknown' as const }])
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
): Required<Pick<BotActingTurnLookups, 'bot' | 'onTeam' | 'personName'>> {
  const { records } = runtime.parts.bots
  const bot = botOfSession(records, sessionId)
  return {
    bot,
    // Not known counts as one: whoever asked is looked for past Orca's own messages.
    onTeam: bot !== null && (!records.shareRoles.readable() || !!records.shareRoles.teamOf(bot.id)),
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
  people: Pick<BotActingTurnLookups, 'bot' | 'onTeam' | 'personName'>
): BotActingTurnLookups {
  return {
    requestIdsOf: (messageId: string) => requestIdsOfMail(db, messageId),
    botRequestActsFor: (messageId: string) => botRequestActsFor(db, messageId),
    taskIsFor: (dispatchId: string) => {
      const stamp = db.dispatches.getDispatchContextById(dispatchId)?.acts_for
      return stamp ? stampedActsFor(stamp) : null
    },
    workerMailIsFor: (messageId: string) => workerMailIsFor(db, messageId),
    conversationActsFor: actsFor,
    automationPlace: (run?: AutomationRunMessage) =>
      automationPlace(runtime, sessionId, run, conversation),
    conversationWorkspaceId: conversation ? workspaceOfConversation(conversation) : null,
    ...people
  }
}
