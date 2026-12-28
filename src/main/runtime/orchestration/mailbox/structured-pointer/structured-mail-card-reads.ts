/** What the chat's journal says of a mail card the lane admitted. */

import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredSendAnswer as StructuredMailSendState } from '../../../../native-chat/agent-session-wire/delivery/structured-agent-session-queued-send-answer'

/** The host that admitted the send answers for it; this lane only acts on that answer. */
export async function observeMailSend(
  sessionId: string,
  operationId: string
): Promise<StructuredMailSendState> {
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return { kind: 'unreadable' }
  }
  try {
    return await host.reads.sendAnswer(sessionId, operationId)
  } catch {
    // Unreadable proves nothing, least of all that nothing was sent.
    return { kind: 'unreadable' }
  }
}

/** The card still waits its turn in the chat's queue: not handed over, returned or held. Unlike the
 *  send's answer, which reads a held or returned card as waiting too. */
export async function waitingMailCard(sessionId: string, operationId: string): Promise<boolean> {
  try {
    const conversation = await getStructuredAgentSessionHost()?.conversation(sessionId)
    const card = await conversation?.journal.queuedMessages.get(operationId)
    return card?.state === 'waiting' && card.holdReason === null
  } catch {
    return false
  }
}

/** An Antigravity room seat at work on a person's post. Work that can't be read holds nothing: the
 *  send answers for it. */
export async function turnKeepsMailOut(sessionId: string): Promise<boolean> {
  const host = getStructuredAgentSessionHost()
  if (
    !isBotGroupMemberSession(sessionId) ||
    host?.deps.store.getRecord(sessionId)?.provider !== 'antigravity'
  ) {
    return false
  }
  try {
    // The newest message it was sent, since a sent message has no turn until the agent starts on it.
    const [work, newest] = await Promise.all([
      host.reads.currentWorkAtRest(sessionId),
      host.journalReads(sessionId).then((reads) => reads.promptItem('last'))
    ])
    const body = newest?.body
    // Orca marks what it sends for another agent, a run, an item or a report.
    const personsPost = body?.kind === 'message' && !body.from && !body.memorySource && !body.origin
    return work?.working() === true && personsPost
  } catch {
    return false
  }
}
