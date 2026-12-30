// The one handoff a worker is started for, only when Orca's records make it certain: the item it is
// started on or, for a start that names nothing, the turn that makes it. Anything else has no link, and
// is not counted.
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import { storedRecipient } from '../../../../../orchestration/dock/worker-dock-delegations'
import { workerDockSourceOfSession } from '../../../../../orchestration/dock/worker-dock-source'
import { mailIdsOf } from '../../../../../../bots/turns/bot-turn-window'
import { requireStructuredHost } from '../../../../../../bots/chats/bot-chat-session'

export async function handoffOfWorkerStart(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  sessionId: string | undefined,
  /** `named`: the start names its item or question, so the turn's own handoff says nothing about it. */
  { item, named }: { item?: { messageId: string; chatId: string }; named: boolean }
): Promise<string | undefined> {
  if (!sessionId) {
    return undefined
  }
  try {
    return named
      ? item && itemHandoff(db, sessionId, item)
      : await turnHandoff(runtime, db, sessionId)
  } catch {
    // Only a count depends on it, so a failed read never holds up a start.
    return undefined
  }
}

/** The mail that handed the item to this chat, while the item is still where that mail put it. */
function itemHandoff(
  db: OrchestrationDb,
  sessionId: string,
  { messageId, chatId }: { messageId: string; chatId: string }
): string | undefined {
  const mail = db.inbox.getMessageById(messageId)
  const recipient =
    mail?.type === 'handoff' && mail.to_handle.endsWith(chatId)
      ? storedRecipient(db, mail.to_handle)
      : null
  return recipient && workerDockSourceOfSession(recipient) === workerDockSourceOfSession(sessionId)
    ? messageId
    : undefined
}

/** The handoff that opened the running turn, when the turn took nothing else. Reads only that turn's
 *  own rows, each by index. */
async function turnHandoff(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  sessionId: string
): Promise<string | undefined> {
  const reads = await (await requireStructuredHost(runtime)).journalReads(sessionId)
  const turn = await reads.newestTurn()
  if (turn?.state !== 'running') {
    return undefined
  }
  const { opener, messages } = await reads.turnAttribution(turn.turnId, Number.MAX_SAFE_INTEGER)
  if (!opener || messages?.length !== 1 || messages[0]!.itemId !== opener.itemId) {
    return undefined
  }
  const [mail, ...more] = mailIdsOf(opener.body)
  // A group send's copies hand work to no one chat; only a request is always mailed to one.
  return mail && more.length === 0 && db.botRequests.getBotRequest(mail)?.purpose === 'handoff'
    ? mail
    : undefined
}
