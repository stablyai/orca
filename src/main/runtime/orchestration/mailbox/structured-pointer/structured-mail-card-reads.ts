/** What the chat's journal says of a mail card the lane admitted. */

import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { StructuredSendAnswer as StructuredMailSendState } from '../../../../native-chat/agent-session-wire/delivery/structured-agent-session-queued-send-answer'
import { mailJoinsStructuredTurn } from '../../../../native-chat/agent-session-wire/delivery/structured-agent-session-queued-wiring'
import type { ChatMailAdmitFacts } from '../delivery-hold/mailbox-delivery-hold'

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
    return await host.sendAnswer(sessionId, operationId)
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

/** Whether a session's admit facts allow starting or joining a turn cleanly. */
export const admitAllowsTurn = (a: ChatMailAdmitFacts | null, turnRunning: boolean) =>
  a?.attached === true &&
  a.turnRunning === turnRunning &&
  a.fenced &&
  a.refusal === null &&
  !a.behindPrompt &&
  !a.failedTurn

/** Whether a queued card can join a running steerable turn on `sessionId` right now. */
export async function canJoinStructuredTurn(
  id: string,
  readAdmit: (id: string) => Promise<ChatMailAdmitFacts | null>
): Promise<boolean> {
  const host = getStructuredAgentSessionHost()
  return Boolean(
    host &&
    mailJoinsStructuredTurn(host.deps, id) &&
    admitAllowsTurn(await readAdmit(id).catch(() => null), true)
  )
}

/** Mutation-lane TOCTOU re-check for passive-only cards using direct journal reads (no lane re-entry). */
export async function canPassiveJoin(
  host: StructuredAgentSessionHost,
  id: string,
  running: boolean
) {
  const work =
    running && mailJoinsStructuredTurn(host.deps, id)
      ? await host.currentWork(id).catch(() => null)
      : null
  return Boolean(work?.activeTurnId() && !work.hasActionablePrompt())
}

/** Atomic admission options for passive-only cards: require a running steerable active turn at commit. */
export const passiveTurnGuard = (
  host: StructuredAgentSessionHost,
  id: string,
  onRefuse: () => never
) => ({
  queueOnly: 'active-turn' as const,
  admitting: () => {
    const ready = host.agentRunning(id) && !host.reads.agentStarting(id)
    if (!ready || !mailJoinsStructuredTurn(host.deps, id)) {
      onRefuse()
    }
  }
})
