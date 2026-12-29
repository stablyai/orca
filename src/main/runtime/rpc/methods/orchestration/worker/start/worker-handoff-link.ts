// The one handoff a worker is started for, only when Orca's records make it certain: the item it is
// started on, else the turn that starts it. Anything else has no link, and is not counted.
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import { storedRecipient } from '../../../../../orchestration/dock/worker-dock-delegations'
import { workerDockSourceOfSession } from '../../../../../orchestration/dock/worker-dock-source'
import { mailIdsOf } from '../../../../../../bots/turns/bot-turn-window'
import { readNewestTurn } from '../../messaging/bot-turn-origin'

export async function handoffOfWorkerStart(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  sessionId: string | undefined,
  item?: { messageId: string; chatId: string }
): Promise<string | undefined> {
  if (!sessionId) {
    return undefined
  }
  try {
    return (item && itemHandoff(db, sessionId, item)) ?? (await turnHandoff(runtime, db, sessionId))
  } catch {
    // Only a count depends on it: a turn no index reaches, or any failed read, never holds up a start.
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

/** The handoff that opened the running turn, when the turn took nothing else. */
async function turnHandoff(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  sessionId: string
): Promise<string | undefined> {
  const { newestWindow } = await readNewestTurn(runtime, db, sessionId, null)
  const mail = newestWindow.length === 1 ? mailIdsOf(newestWindow[0]!.body) : []
  return mail.length === 1 && db.inbox.getMessageById(mail[0]!)?.type === 'handoff'
    ? mail[0]
    : undefined
}
