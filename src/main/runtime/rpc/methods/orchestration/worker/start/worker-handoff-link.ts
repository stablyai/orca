// A named Item can prove a handoff independently of the turn that started the worker.
// Only an unnamed start can inherit a handoff from the turn's opener.
import type { OrchestrationSessionCaller } from '../../../../../orchestration/addressing/orchestration-caller-identity'
import { getStructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import { storedRecipient } from '../../../../../orchestration/dock/worker-dock-delegations'
import { workerDockSourceOfSession } from '../../../../../orchestration/dock/worker-dock-source'
import { mailIdsOf } from '../../../../../../bots/turns/bot-turn-window'
import { requireStructuredHost } from '../../../../../../bots/chats/bot-chat-session'

type StartLinks = {
  handoffMessageId?: string
  creatorTurn?: { sessionId: string; turnItemId: string }
}

export async function handoffOfWorkerStart(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  sessionId: string | undefined,
  /** `named`: the start names its item or question, so the turn's own handoff says nothing about it. */
  {
    item,
    named,
    issued
  }: {
    item?: { messageId: string; chatId: string }
    named: boolean
    issued?: OrchestrationSessionCaller['workerStartTurn']
  }
): Promise<StartLinks> {
  const links: StartLinks = {}
  if (!sessionId) {
    return links
  }
  try {
    if (named && item) {
      links.handoffMessageId = itemHandoff(db, sessionId, item)
    }
    if (named && !issued) {
      return links
    }
    const reads = await (await requireStructuredHost(runtime)).journalReads(sessionId)
    const turn = await reads.newestTurn()
    if (turn?.state !== 'running' || (issued && turn.turnId !== issued.turnId)) {
      return links
    }
    const { opener, messages, turnItemId } = await reads.turnAttribution(
      turn.turnId,
      Number.MAX_SAFE_INTEGER
    )
    if (
      !opener ||
      messages?.length !== 1 ||
      messages[0]!.itemId !== opener.itemId ||
      (issued && turnItemId !== issued.turnItemId)
    ) {
      return links
    }
    if (issued && turnItemId) {
      links.creatorTurn = { sessionId, turnItemId }
    }
    if (!named) {
      const [mail, ...more] = mailIdsOf(opener.body)
      // A group send's copies hand work to no one chat. Only a request goes to one recipient.
      if (mail && more.length === 0 && db.botRequests.getBotRequest(mail)?.purpose === 'handoff') {
        links.handoffMessageId = mail
      }
    }
  } catch {
    // Attribution is optional. Keep an explicit Item handoff if the turn read failed.
  }
  return links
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

/** Placement and worker launch checks may outlive the original turn. */
export async function confirmWorkerCreator(creator: NonNullable<StartLinks['creatorTurn']>) {
  try {
    const work = await getStructuredAgentSessionHost()?.currentWork(creator.sessionId)
    return work?.activeTurn()?.item.itemId === creator.turnItemId ? creator : undefined
  } catch {
    return undefined
  }
}
