/** What the chat's journal says of a mail card the lane admitted. */

import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { StructuredSendAnswer as StructuredMailSendState } from '../../../../native-chat/agent-session-wire/delivery/structured-agent-session-queued-send-answer'
import type { ChatMailAdmitFacts } from '../delivery-hold/mailbox-delivery-hold'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { StructuredMailResend } from '../structured-mail/structured-mail-custody'
import { isPassiveBatch } from '../structured-mail/structured-mail-coalesce'
import type { SenderSnapshotResolver } from '../senders/agent-message-sender'
import type { OrchestrationMessageWaiter } from '../terminal-pointer/mailbox-pointer-eligibility'
import type { StructuredPointerTarget } from './structured-mailbox-pointer-delivery'
import type { StructuredMailCardAdmission } from './structured-mail-card-admission'
import { resendStructuredMailCards } from './structured-mail-card-resend'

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

function mailJoinsStructuredTurn(
  deps: StructuredAgentSessionHost['deps'],
  sessionId: string
): boolean {
  const record = deps.store.getRecord(sessionId)
  return (
    !record ||
    (deps.adapter.steeringMode?.(sessionId) ??
      deps.agents.capabilities(record.provider)?.steering) !== 'queue'
  )
}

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

type GuardInput = {
  sessionId: string
  passiveOnly?: boolean
  externalWake?: boolean
  stillOwed: () => boolean
}

export const mailAdmitGuard = (
  host: StructuredAgentSessionHost,
  { sessionId: id, passiveOnly, externalWake, stillOwed }: GuardInput,
  onRefuse: () => never,
  onObsolete: () => never
) =>
  passiveOnly
    ? {
        queueOnly: 'active-turn' as const,
        admitting: () => {
          const ready = host.agentRunning(id) && !host.reads.agentStarting(id)
          if (!ready || !mailJoinsStructuredTurn(host.deps, id)) {
            onRefuse()
          }
        }
      }
    : externalWake
      ? { admitting: () => (stillOwed() ? undefined : onObsolete()) }
      : {}

/** Release passive-only recovery reservations back to passive selection, then resend remaining cards. */
export async function resendActiveStructuredMailCards<TWaiter extends OrchestrationMessageWaiter>(
  admission: StructuredMailCardAdmission<TWaiter>,
  db: OrchestrationDb,
  mailbox: string,
  target: StructuredPointerTarget,
  resend: readonly StructuredMailResend[],
  outstanding: Set<string> | undefined,
  senderSnapshot: SenderSnapshotResolver,
  waits: { end: (m: string) => void },
  settled: { invalidate: (m: string) => void }
) {
  const sid = target.sessionId
  let pending: StructuredMailResend[] = []
  if (admission.deps.host.mailHeld?.(sid, mailbox) !== true) {
    const byOp = new Map<string, StructuredMailResend[]>()
    for (const item of resend) {
      if (item.row.session_id === sid) {
        const g = byOp.get(item.row.operation_id) ?? []
        g.push(item)
        byOp.set(item.row.operation_id, g)
      }
    }
    const passiveOps = new Set<string>()
    for (const [opId, group] of byOp) {
      const msgs = group.flatMap(({ row }) => db.getMessageById(row.message_id) ?? [])
      if (msgs.length === group.length && isPassiveBatch(mailbox, msgs)) {
        passiveOps.add(opId)
        group.forEach(({ row }) =>
          db.releaseStructuredMailSend(row) ? outstanding?.delete(row.message_id) : undefined
        )
      }
    }
    if (passiveOps.size > 0) {
      settled.invalidate(mailbox)
      waits.end(mailbox)
    }
    pending = resend.filter((i) => i.row.session_id !== sid || !passiveOps.has(i.row.operation_id))
  }
  return resendStructuredMailCards(admission, db, mailbox, target, pending, senderSnapshot)
}
