// Where a bot's running turn's work started, read as cheaply as an optional answer allows: the newest
// turn by index alone and Orca's request records by id, so a person's thread or a handed-over
// request's place. Nothing reads the chat's history, its automation runs or its earlier record; an
// automation's prompt names no place here (its record can't say which thread its results answer).
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { BotRequestAsker } from '../../../../../../shared/bots/bot-acts-for'
import type { BotActingTurn, BotWakingPlace } from '../../../../../bots/bot-request-asker'
import { readNewestBotActingTurn } from '../../../../../bots/bot-acting-turn-read'
import { requestAskersOf } from '../../../../../bots/bot-request-askers-of'
import { requireStructuredHost } from '../../../../../bots/bot-chat-session'
import { chatPaneKey } from '../../../../../external-conversations/external-conversation-chat'
import { botRequestActsFor } from './bot-request-record'
import { workspaceOf } from './bot-recipient'

/** The thread, issue or pull request the running turn's work started in; null when none, or when
 *  only reading the whole chat could tell (thrown as `JournalWindowNotIndexed`). */
export async function readBotTurnOrigin(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  sessionId: string
): Promise<BotWakingPlace | null> {
  return (await readBotTurnStart(runtime, db, sessionId, null)).place
}

/** `readBotTurnOrigin`, plus whom the turn acts for when that read is firm: a message opened the
 *  newest turn (not only a worker's report), and `chatId`'s record existed or an automation's run
 *  opened it. Null otherwise, and with no `chatId`. */
export async function readBotTurnStart(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  sessionId: string,
  /** The chat's /clear root, whose record the turn reads by id. */
  chatId: string | null
): Promise<{
  place: BotWakingPlace | null
  actsFor: BotRequestAsker[] | null
  /** The turn when this read alone settles the request it acts on, as the send path's wider read
   *  would (a message or request opened the newest turn, not Orca's own continue); null when only
   *  that read can tell. */
  chainTurn: BotActingTurn | null
}> {
  const key = runtime.getExternalConversationSeam()?.replyTarget(chatPaneKey(sessionId))?.key
  const recorded = chatId ? db.getBotConversationActsFor(chatId)?.actsFor : undefined
  const host = await requireStructuredHost(runtime)
  const turn = await readNewestBotActingTurn(
    await host.journalReads(sessionId),
    {
      isBotRequest: (messageId) => db.getBotRequest(messageId) !== undefined,
      botRequestActsFor: (messageId) => botRequestActsFor(db, messageId),
      conversationActsFor: recorded ?? [],
      automationPlace: () => null,
      conversationWorkspaceId: key ? workspaceOf(key.externalId) : null
    },
    undefined,
    false
  )
  const firm =
    chatId !== null &&
    turn.rootItemId !== null &&
    turn.readBack !== true &&
    (recorded !== undefined || turn.automationRun === true)
  return {
    place: turn.originPlace ?? null,
    actsFor: firm ? requestAskersOf(turn) : null,
    chainTurn:
      turn.rootItemId !== null && turn.readBack !== true && turn.openedByOrca !== true ? turn : null
  }
}
