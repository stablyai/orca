// Whose handed-over work a worker is started for, from what Orca recorded: the item it is started on,
// else the mail the starting turn took. Never guessed: an unknown link is left out.
import { parseOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import { handedOverChats } from '../../../../../orchestration/db/dispatch-context/handed-over-chats'
import { readMessageSenderDispatch } from '../../../../../orchestration/db/messages/message-sender-dispatch'
import { workerDockSourceOfSession } from '../../../../../orchestration/dock/worker-dock-source'
import { botOfSession } from '../../../../../../bots/chats/bot-session-tabs'
import { mailIdsOf } from '../../../../../../bots/turns/bot-turn-window'
import { requestIdsOfMail } from '../../messaging/bot-request-record'
import { parentRequestOf } from '../../messaging/bot-turn-requests'
import { readNewestTurn } from '../../messaging/bot-turn-origin'

/** The chats (/clear roots) that handed over the work the calling chat starts a worker for. */
export async function readHandedOverBy(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  sessionId: string | undefined,
  item?: { origin: string; itemMadeByChat?: string }
): Promise<string[]> {
  const chat = sessionId && workerDockSourceOfSession(sessionId)
  if (
    !chat ||
    !db.db.prepare('SELECT 1 FROM worker_dock_delegations WHERE target = ? LIMIT 1').get(chat)
  ) {
    return []
  }
  const maker = item?.itemMadeByChat && workerDockSourceOfSession(item.itemMadeByChat)
  if (maker && maker !== chat) {
    return [maker]
  }
  const ofTurn = await handedOverByTurn(runtime, db, sessionId, chat)
  return ofTurn.length > 0 || !item ? ofTurn : handedOverByItem(db, item.origin, chat)
}

async function handedOverByTurn(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  sessionId: string,
  chat: string
): Promise<string[]> {
  try {
    const botId = botOfSession(runtime.bots, sessionId)?.id
    const { newestWindow } = await readNewestTurn(runtime, db, sessionId, null, 'always')
    const mail = newestWindow.flatMap((message) => mailIdsOf(message.body))
    return [...new Set(mail.flatMap((id) => handedOverByMail(db, id, chat, botId)))]
  } catch (error) {
    // The count is a display fact: never refuse a start for it.
    console.warn('[orchestration] could not read whose handoff a worker is for', error)
    return []
  }
}

/** A handoff (or a notice listing some) names its sender; an answer to this chat's own request, the
 *  handoff that request was sent for; a worker's report, whatever that worker was started for. */
function handedOverByMail(
  db: OrchestrationDb,
  messageId: string,
  chat: string,
  botId: string | undefined
): string[] {
  const requests = requestIdsOfMail(db, messageId)
  const parent = botId && requests.length === 0 ? parentRequestOf(db, botId, messageId) : null
  const senders = (requests.length > 0 ? requests : [parent ?? messageId]).flatMap((id) => {
    const message = db.inbox.getMessageById(id)
    const from = message?.type === 'handoff' ? parseOrcaSessionAddress(message.from_handle) : null
    return from ? [workerDockSourceOfSession(from)] : []
  })
  if (senders.length > 0) {
    return senders
  }
  const reporter = readMessageSenderDispatch(db, messageId)?.dispatchId
  const dispatch = reporter ? db.dispatches.getDispatchContextById(reporter) : undefined
  return dispatch?.creator_orca_session_id === chat ? handedOverChats(dispatch.handed_over_by) : []
}

/** What this chat's newest linked worker on the same item was started for. */
function handedOverByItem(db: OrchestrationDb, origin: string, chat: string): string[] {
  const row = db.db
    .prepare(
      `SELECT handed_over_by FROM dispatch_contexts
       WHERE origin_ref = ? AND +creator_orca_session_id = ? AND handed_over_by IS NOT NULL
       ORDER BY rowid DESC LIMIT 1`
    )
    .get(origin, chat)
  return typeof row?.handed_over_by === 'string' ? handedOverChats(row.handed_over_by) : []
}
