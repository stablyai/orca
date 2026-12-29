import { settleStructuredLaunchFirstMessageFromJournal } from '@/lib/agent-session/launch/structured-agent-session-launch-input'
import type { AgentSessionQueuedMessage } from '#shared/agent-session/requests/agent-session-queued-message-wire'
import type { AgentJournalCursor } from '../../../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalSubmission } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionWriteNotDoneParts } from '../../../../../../shared/agent-session/failures/agent-session-refusal-notice'
import {
  structuredAgentSessionReadCoversSend,
  structuredAgentSessionSettledSends
} from '../../../../../../shared/agent-session/requests/structured-agent-session-send-settlement'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { dispatchStructuredAgentSessionSend } from './structured-agent-session-send-dispatch'
import { resetStructuredAgentSessionReadOwnersForTests } from '@/runtime/native-chat/session-read/structured-agent-session-read-owner-registry'
import {
  forgetStructuredAgentSessionFence,
  resetStructuredAgentSessionFencesForTests
} from '@/lib/agent-session/messaging/structured-agent-session-send-attempt'
import {
  applyStructuredAgentSessionSendDelivery,
  prepareStructuredAgentSessionSendSlot,
  takeStructuredAgentSessionSendSlot,
  type StructuredAgentSessionCreateSend,
  type StructuredAgentSessionReservedSend,
  type StructuredAgentSessionSendInput
} from './structured-agent-session-send-slot'
import {
  chatSendTimers,
  pendingChatTimerSave,
  clearStructuredAgentSessionPendingSends,
  findStructuredAgentSessionPendingSend,
  getStructuredAgentSessionPendingSends,
  publishStructuredAgentSessionSends,
  structuredAgentSessionsWithPendingSends,
  updateStructuredAgentSessionPendingSend,
  type StructuredAgentSessionPendingSend
} from '@/lib/agent-session/messaging/structured-agent-session-pending-sends'
import {
  claimStructuredAgentSessionSendChain,
  clearStructuredAgentSessionSendChain,
  enqueueChainedSend,
  shouldChainStructuredAgentSessionSend
} from './structured-agent-session-upload-queue'
import {
  beginSend,
  finish,
  handBack,
  handBackRefused,
  pendingStructuredAgentSessionSendSettlement,
  reservations,
  resetStructuredAgentSessionSendTeardownForTests,
  retainUnconfirmed,
  runtimes,
  settleRecorded,
  stopStructuredAgentSessionPendingSend,
  STRUCTURED_AGENT_SESSION_SEND_BUDGET_MS,
  type StructuredAgentSessionSendSettlement,
  type StructuredAgentSessionSent
} from './structured-agent-session-send-runtime'
// Bound live sends independently of ordinary in-memory input; only exact host facts reconcile it.

export { pendingStructuredAgentSessionSendSettlement, stopStructuredAgentSessionPendingSend }
export const retryStructuredAgentSessionPendingSend = (clientMessageId: string): void =>
  reservations.get(clientMessageId)?.retry?.()
export const dismissStructuredAgentSessionPendingSend = (clientMessageId: string): void =>
  reservations.get(clientMessageId)?.stop('dismiss')

/** Reserve one chat send; chains behind any in-flight send in FIFO order, and returns null while a hold blocks sends. */
export function sendStructuredAgentSessionMessage(
  input: StructuredAgentSessionSendInput & { target: RuntimeClientTarget }
): StructuredAgentSessionSent | null {
  if (shouldChainStructuredAgentSessionSend(input)) {
    const reservation = createSendReservation(
      input.prepareAttachments ? { ...input, uploadState: 'uploading' } : input
    )
    if (reservation) {
      enqueueChainedSend(input, reservation, (controls) =>
        Object.assign(reservations.get(reservation.clientMessageId) ?? {}, controls)
      )
    }
    return reservation
  }
  const entry = takeStructuredAgentSessionSendSlot(input)
  if (!entry) {
    return null
  }
  input.onCreated?.(entry.clientMessageId)
  const sent = dispatchStructuredAgentSessionSend(entry, input.target)
  claimStructuredAgentSessionSendChain(input.sessionId, sent.outcome)
  return sent
}

export type { StructuredAgentSessionCreateSend, StructuredAgentSessionReservedSend }

/** Reserve the launch prompt at click time so later typing cannot overtake it before chat creation. */
export const reserveStructuredAgentSessionSend = (
  input: StructuredAgentSessionSendInput
): StructuredAgentSessionReservedSend | null => createSendReservation(input, true)

function createSendReservation(
  input: StructuredAgentSessionSendInput,
  externallyReserved = false
): StructuredAgentSessionReservedSend | null {
  const entry = takeStructuredAgentSessionSendSlot(input, externallyReserved)
  if (!entry) {
    return null
  }
  // Once sent, the entry is the send's: what it keeps after settling is not the reservation's.
  let sent = false
  let dispatching = false
  let settleReservation = (_settlement: StructuredAgentSessionSendSettlement): void => {}
  const settlement = new Promise<StructuredAgentSessionSendSettlement>((resolve) => {
    settleReservation = (result) => {
      reservations.delete(entry.clientMessageId)
      resolve(result)
    }
  })
  const outcome = settlement.then((result) => result.outcome)
  const predecessor = externallyReserved
    ? claimStructuredAgentSessionSendChain(entry.sessionId, outcome)
    : undefined
  const held = (): StructuredAgentSessionPendingSend | undefined =>
    sent ? undefined : findStructuredAgentSessionPendingSend(entry.sessionId, entry.clientMessageId)
  const deadline = setTimeout(() => {
    const current = held()
    if (current) {
      handBack(current, ['unreachable', ...agentSessionWriteNotDoneParts('composer-send')])
      settleReservation({ outcome: 'returned' })
    }
  }, STRUCTURED_AGENT_SESSION_SEND_BUDGET_MS)
  const release = (): void => {
    reservations.get(entry.clientMessageId)?.cancel?.('drop')
    clearTimeout(deadline)
    if (held()) {
      updateStructuredAgentSessionPendingSend(entry.sessionId, entry.clientMessageId, null)
      settleReservation({ outcome: 'dropped' })
    }
  }
  const failHeld = (notice: string | null, reason?: 'dismiss' | 'stop'): void => {
    const current = held()
    if (!current) {
      return
    }
    if (reason) {
      reservations.get(entry.clientMessageId)?.cancel?.(reason)
    }
    clearTimeout(deadline)
    handBack(current, null)
    if (notice !== null) {
      publishStructuredAgentSessionSends(entry.sessionId, { notice })
    }
    settleReservation({ outcome: 'returned' })
  }
  reservations.set(entry.clientMessageId, {
    stop: (reason = 'stop') => failHeld(null, reason),
    drop: release,
    settlement
  })
  return {
    clientMessageId: entry.clientMessageId,
    fail: (notice) => failHeld(notice),
    outcome,
    settlement,
    active: () => held() !== undefined,
    legacy: () => clearTimeout(deadline),
    prepare: (input) => prepareStructuredAgentSessionSendSlot(held(), input),
    send: (target, options) => {
      const current = dispatching
        ? undefined
        : applyStructuredAgentSessionSendDelivery(held(), options)
      if (!current) {
        return null
      }
      clearTimeout(deadline)
      const dispatch = (pending: StructuredAgentSessionPendingSend) => {
        sent = true
        reservations.delete(entry.clientMessageId)
        const sending = dispatchStructuredAgentSessionSend(pending, target)
        void sending.settlement.then(settleReservation)
        return sending
      }
      if (!predecessor) {
        return dispatch(current)
      }
      dispatching = true
      void predecessor.then(() => {
        const pending = held()
        if (pending) {
          dispatch(pending)
        }
      })
      return { clientMessageId: entry.clientMessageId, outcome, settlement }
    },
    create: (target) => {
      const current = held()
      if (!current) {
        return null
      }
      sent = true
      reservations.delete(entry.clientMessageId)
      clearTimeout(deadline)
      const remaining = STRUCTURED_AGENT_SESSION_SEND_BUDGET_MS - (Date.now() - current.queuedAt)
      if (remaining <= 0) {
        handBack(current, ['unreachable', ...agentSessionWriteNotDoneParts('composer-send')])
        settleReservation({ outcome: 'returned' })
        return null
      }
      const sending = beginSend(current, target, remaining)
      const activity = runtimes.get(current.clientMessageId)?.activity
      void sending.settlement.then(settleReservation)
      return {
        ...sending,
        message: { clientMessageId: current.clientMessageId, body: current.body },
        issue: () => {
          if (!runtimes.has(current.clientMessageId)) {
            return false
          }
          activity?.issue()
          updateStructuredAgentSessionPendingSend(current.sessionId, current.clientMessageId, {
            issued: true
          })
          return true
        },
        settle: (result) => {
          activity?.settle(false)
          const pending = findStructuredAgentSessionPendingSend(
            current.sessionId,
            current.clientMessageId
          )
          if (!pending || pending.phase === 'recorded') {
            return
          }
          if (result.kind === 'recorded') {
            settleRecorded(pending, result.submission, { target, cursor: result.cursor })
          } else if (result.kind === 'unconfirmed') {
            retainUnconfirmed(pending)
          } else if (result.failure) {
            handBackRefused(pending, result.failure)
          } else {
            handBack(pending, agentSessionWriteNotDoneParts('composer-send'))
          }
        }
      }
    },
    release
  }
}

export function settleStructuredAgentSessionSendsFromJournal(
  sessionId: string,
  submissions: readonly AgentJournalSubmission[],
  queuedMessageIds: readonly string[],
  cursor?: AgentJournalCursor | null,
  queuedMessages?: readonly AgentSessionQueuedMessage[] | null
): void {
  const entries = getStructuredAgentSessionPendingSends(sessionId)
  let facts: ReturnType<typeof structuredAgentSessionSettledSends> | undefined
  const settled = () =>
    (facts ??= structuredAgentSessionSettledSends(submissions, queuedMessageIds))
  settleStructuredLaunchFirstMessageFromJournal(sessionId, () => settled().recorded, cursor)
  if (entries.length === 0) {
    return
  }
  const { cards, recorded } = settled()
  for (const entry of entries) {
    const submission = recorded.get(entry.clientMessageId)
    if (cards.has(entry.clientMessageId)) {
      finish(entry, 'recorded', undefined, 'queued')
    } else if (
      entry.phase === 'recorded' &&
      (entry.recordedDisposition === 'queued'
        ? queuedMessages && queuedMessages !== entry.recordedQueue
        : structuredAgentSessionReadCoversSend(cursor, entry.recordedCursor))
    ) {
      finish(entry, 'recorded', undefined, entry.recordedDisposition)
    } else if (submission) {
      settleRecorded(entry, submission)
    }
  }
}

/** Stop returns unissued sends silently; issued requests settle from their answer without retry. */
export function stopStructuredAgentSessionSends(sessionId: string): void {
  pendingChatTimerSave(sessionId)?.abort()
  for (const timer of chatSendTimers(sessionId)) {
    void timer.pause()
  }
  for (const entry of getStructuredAgentSessionPendingSends(sessionId)) {
    stopStructuredAgentSessionPendingSend(sessionId, entry.clientMessageId)
  }
}

export function dropStructuredAgentSessionSends(sessionId: string): void {
  pendingChatTimerSave(sessionId)?.abort()
  for (const timer of chatSendTimers(sessionId)) {
    void timer.cancel()
  }
  for (const entry of getStructuredAgentSessionPendingSends(sessionId)) {
    const runtime = runtimes.get(entry.clientMessageId)
    reservations.get(entry.clientMessageId)?.drop()
    if (runtime) {
      runtime.abort.abort()
      runtime.activity.settle(false)
      clearTimeout(runtime.deadline)
      runtimes.delete(entry.clientMessageId)
      runtime.resolve({ outcome: 'dropped' })
    }
  }
  clearStructuredAgentSessionSendChain(sessionId)
  forgetStructuredAgentSessionFence(sessionId)
  clearStructuredAgentSessionPendingSends(sessionId)
}

export function resetStructuredAgentSessionSendsForTests(): void {
  resetStructuredAgentSessionSendTeardownForTests()
  resetStructuredAgentSessionReadOwnersForTests()
  for (const sessionId of structuredAgentSessionsWithPendingSends()) {
    publishStructuredAgentSessionSends(sessionId, { holds: 0 })
    dropStructuredAgentSessionSends(sessionId)
  }
  resetStructuredAgentSessionFencesForTests()
}
