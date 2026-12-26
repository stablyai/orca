// Where a bot's running turn's work started, read as cheaply as an optional answer allows: the newest
// turn by index alone and Orca's request records by id, so a person's thread or a handed-over
// request's place. Nothing reads the chat's history, its automation runs or its earlier record; an
// automation's prompt names no place here (its record can't say which thread its results answer).
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { BotRequestAsker } from '../../../../../../shared/bots/access/bot-acts-for'
import {
  readBotActingTurnWithin,
  type BotWakingPlace
} from '../../../../../bots/access/bot-request-asker'
import { requestAskersOf } from '../../../../../bots/access/bot-request-askers-of'
import { requireStructuredHost } from '../../../../../bots/chats/bot-chat-session'
import {
  isSuppressedSlackAskTurn,
  verifyDirectChatOrigin,
  verifyDirectSlackOrigin,
  type BotItemSlackOrigin
} from '../../../../../bots/items/bot-item-slack-origin'
import type { BotItemChatOrigin } from '../../../../../bots/items/bot-item-chat-card-sql'
import {
  isRootTurnRecord,
  isRootUserMessage,
  turnMessages
} from '../../../../../bots/turns/bot-turn-messages'
import { chatPaneKey } from '../../../../../external-conversations/external-conversation-chat'
import { getProfileUserDataPath } from '../../../../../orca-profiles/profile-storage-paths'
import {
  knownHostInstallationId,
  loadOrCreateHostInstallationId
} from '../../../../hosts/platform-probe/host-descriptor'
import { botRequestActsFor, requestIdsOfMail } from './bot-request-record'
import { workspaceOfConversation } from '../../../../../bots/access/bot-stamped-askers'

/** Chats that show an item's question where a person started the item. */
const ITEM_CARD_SOURCES = new Set(['slack', 'lark', 'telegram'])

async function readNewestTurn(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  sessionId: string,
  chatId: string | null,
  fallback: 'chat' | 'always' | false = false
) {
  const seam = runtime.getExternalConversationSeam()
  const link = seam?.linkForSession?.(sessionId) ?? null
  const target = seam?.replyTarget(chatPaneKey(sessionId)) ?? null
  const conversation = target
    ? { ...target.key, ...(target.slackPlace ? { slackPlace: target.slackPlace } : {}) }
    : link
  const recorded = chatId
    ? db.botConversationActsFor.getBotConversationActsFor(chatId)?.actsFor
    : undefined
  const reads = await (await requireStructuredHost(runtime)).journalReads(sessionId)
  const base = { latestTurns: 1, turnShape: true, anchorsOnly: true }
  const retry =
    fallback === 'always' ||
    (fallback === 'chat' && link !== null && ITEM_CARD_SOURCES.has(link.source))
  const { snapshot } = await reads.operationWindow({ ...base, indexedOnly: true }).catch((err) => {
    if (retry && err instanceof Error && err.name === 'JournalWindowNotIndexed') {
      return reads.operationWindow(base)
    }
    throw err
  })
  const requestIdsOf = (id: string) => requestIdsOfMail(db, id)
  const turn = readBotActingTurnWithin(
    snapshot.items,
    {
      requestIdsOf,
      botRequestActsFor: (id) => botRequestActsFor(db, id),
      conversationActsFor: recorded ?? [],
      automationPlace: () => null,
      conversationWorkspaceId: conversation ? workspaceOfConversation(conversation) : null
    },
    snapshot.submissions,
    null
  )!
  const last = snapshot.items.findLast(isRootTurnRecord)
  const msg = last ? null : snapshot.items.findLast(isRootUserMessage)
  const newestWindow = last
    ? (turnMessages(snapshot.items, snapshot.submissions, [last])[0] ?? [])
    : msg
      ? [msg]
      : []
  return { link, recorded, turn, newestWindow, requestIdsOf }
}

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
  chatId: string | null,
  botId?: string
): Promise<{
  place: BotWakingPlace | null
  actsFor: BotRequestAsker[] | null
  slackOrigin: BotItemSlackOrigin | null
  chatOrigin: BotItemChatOrigin | null
}> {
  const mode = botId && chatId !== null ? 'chat' : false
  const r = await readNewestTurn(runtime, db, sessionId, chatId, mode)
  const { turn, recorded } = r
  const firm =
    chatId !== null &&
    turn.rootItemId !== null &&
    turn.readBack !== true &&
    (recorded !== undefined || turn.automationRun === true)
  let slackOrigin: BotItemSlackOrigin | null = null
  if (mode && r.link?.source === 'slack') {
    try {
      const accountId = runtime.getConnectorCloud?.()?.signedInAccount() ?? null
      const dir = accountId ? getProfileUserDataPath() : null
      const hostId = dir
        ? (knownHostInstallationId(dir) ?? (await loadOrCreateHostInstallationId(dir)))
        : null
      slackOrigin = verifyDirectSlackOrigin({
        accountId,
        hostId,
        botId: botId!,
        rootChatId: chatId!,
        ...r
      })
    } catch {
      slackOrigin = null
    }
  }
  return {
    place: turn.originPlace ?? null,
    actsFor: firm ? requestAskersOf(turn) : null,
    slackOrigin,
    chatOrigin: mode ? verifyDirectChatOrigin({ botId: botId!, rootChatId: chatId!, ...r }) : null
  }
}

/** True when a `bots.items.set` ask must stay out of the chat the item started in. */
export async function shouldSuppressSlackOriginAsk(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  sessionId: string,
  chatId: string,
  origin: BotItemSlackOrigin | BotItemChatOrigin
): Promise<boolean> {
  try {
    const r = await readNewestTurn(runtime, db, sessionId, chatId, 'always')
    return isSuppressedSlackAskTurn({ origin, ...r })
  } catch {
    return true
  }
}
