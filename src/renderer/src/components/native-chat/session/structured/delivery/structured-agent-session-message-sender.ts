import { settleStructuredLaunchFirstMessageFromJournal } from '@/lib/agent-session/launch/structured-agent-session-launch-input'
import type { AgentJournalCursor } from '../../../../../../../shared/agent-session/journal/agent-session-journal-identity'
import { structuredAgentSessionSendBody } from '../../../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type { AgentJournalSubmission } from '../../../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentSessionFirstMessage } from '../../../../../../../shared/agent-session/lifecycle/operations/structured-agent-session-create'
import { agentSessionWriteNotDoneParts } from '../../../../../../../shared/agent-session/failures/agent-session-refusal-notice'
import type { AgentSessionWriteFailure } from '../../../../../../../shared/agent-session/failures/agent-session-write-failure'
import {
  structuredAgentSessionReadCoversSend,
  structuredAgentSessionSettledSends
} from '../../../../../../../shared/agent-session/requests/structured-agent-session-send-settlement'
import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { dispatchStructuredAgentSessionSend } from './structured-agent-session-send-dispatch'
import { resetStructuredAgentSessionReadOwnersForTests } from '../read/structured-agent-session-read-owner-registry'
import {
  forgetStructuredAgentSessionFence,
  resetStructuredAgentSessionFencesForTests
} from './structured-agent-session-send-attempt'
import {
  takeStructuredAgentSessionSendSlot,
  type StructuredAgentSessionSendInput
} from './structured-agent-session-send-slot'
import {
  clearStructuredAgentSessionPendingSends,
  findStructuredAgentSessionPendingSend,
  getStructuredAgentSessionPendingSends,
  publishStructuredAgentSessionSends,
  structuredAgentSessionHasUploadWaitingSend,
  structuredAgentSessionsWithPendingSends,
  updateStructuredAgentSessionPendingSend,
  type StructuredAgentSessionPendingSend
} from './structured-agent-session-pending-sends'
import {
  clearStructuredAgentSessionUploadChain,
  enqueueUploadWaitingSend
} from './structured-agent-session-upload-queue'
import {
  beginSend,
  finish,
  handBack,
  handBackRefused,
  pendingStructuredAgentSessionSendSettlement,
  reservations,
  retainUnconfirmed,
  runtimes,
  settleRecorded,
  stopStructuredAgentSessionPendingSend,
  STRUCTURED_AGENT_SESSION_SEND_BUDGET_MS,
  type StructuredAgentSessionSendOutcome,
  type StructuredAgentSessionSendSettlement,
  type StructuredAgentSessionSent
} from './structured-agent-session-send-runtime'
// Bound live sends independently of ordinary in-memory input; only exact host facts reconcile it.

export { pendingStructuredAgentSessionSendSettlement, stopStructuredAgentSessionPendingSend }
export const retryStructuredAgentSessionPendingSend = (clientMessageId: string): void =>
  reservations.get(clientMessageId)?.retry?.()
export const dismissStructuredAgentSessionPendingSend = (clientMessageId: string): void =>
  reservations.get(clientMessageId)?.drop()

/** Reserve one chat send; resolve as recorded, returned, unconfirmed or dropped, and return null while another is outstanding. */
export function sendStructuredAgentSessionMessage(
  input: StructuredAgentSessionSendInput & { target: RuntimeClientTarget }
): StructuredAgentSessionSent | null {
  if (input.prepareAttachments || structuredAgentSessionHasUploadWaitingSend(input.sessionId)) {
    const reservation = reserveStructuredAgentSessionSend({ ...input, uploadState: 'uploading' })
    if (!reservation) {
      return null
    }
    enqueueUploadWaitingSend(input, reservation, (retry) => {
      const handle = reservations.get(reservation.clientMessageId)
      if (handle) {
        handle.retry = retry
      }
    })
    return reservation
  }
  const entry = takeStructuredAgentSessionSendSlot(input)
  if (!entry) {
    return null
  }
  input.onCreated?.(entry.clientMessageId)
  return dispatchStructuredAgentSessionSend(entry, input.target)
}

export type StructuredAgentSessionReservedSend = {
  clientMessageId: string
  fail: (notice: string) => void
  outcome: Promise<StructuredAgentSessionSendOutcome>
  settlement: Promise<StructuredAgentSessionSendSettlement>
  /** Older creates wait for acquisition; their send budget still begins at send. */
  legacy: () => void
  active: () => boolean
  prepare: (
    input: Pick<StructuredAgentSessionSendInput, 'text' | 'attachments' | 'skills'>
  ) => boolean
  /** Sends it once the chat exists; null when the reservation was released or dropped meanwhile. */
  send: (target: RuntimeClientTarget) => StructuredAgentSessionSent | null
  /** The same message, owned by create instead of a later send request. */
  create: (target: RuntimeClientTarget) => StructuredAgentSessionCreateSend | null
  release: () => void
}

export type StructuredAgentSessionCreateSend = StructuredAgentSessionSent & {
  message: StructuredAgentSessionFirstMessage
  issue: () => boolean
  settle: (
    result:
      | { kind: 'recorded'; submission: AgentJournalSubmission; cursor?: AgentJournalCursor }
      | { kind: 'refused'; failure?: AgentSessionWriteFailure }
      | { kind: 'unconfirmed' }
  ) => void
}

/** Reserve the launch prompt at click time so later typing cannot overtake it before chat creation. */
export function reserveStructuredAgentSessionSend(
  input: StructuredAgentSessionSendInput
): StructuredAgentSessionReservedSend | null {
  const entry = takeStructuredAgentSessionSendSlot(input)
  if (!entry) {
    return null
  }
  // Once sent, the entry is the send's: what it keeps after settling is not the reservation's.
  let sent = false
  let settleReservation = (_settlement: StructuredAgentSessionSendSettlement): void => {}
  const settlement = new Promise<StructuredAgentSessionSendSettlement>((resolve) => {
    settleReservation = (result) => {
      reservations.delete(entry.clientMessageId)
      resolve(result)
    }
  })
  const outcome = settlement.then((result) => result.outcome)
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
    clearTimeout(deadline)
    if (held()) {
      updateStructuredAgentSessionPendingSend(entry.sessionId, entry.clientMessageId, null)
      settleReservation({ outcome: 'dropped' })
    }
  }
  reservations.set(entry.clientMessageId, {
    stop: () => {
      const current = held()
      if (current) {
        clearTimeout(deadline)
        handBack(current, null)
        settleReservation({ outcome: 'returned' })
      }
    },
    drop: release,
    settlement
  })
  return {
    clientMessageId: entry.clientMessageId,
    fail: (notice) => {
      const current = held()
      if (current) {
        clearTimeout(deadline)
        handBack(current, null)
        publishStructuredAgentSessionSends(entry.sessionId, { notice })
        settleReservation({ outcome: 'returned' })
      }
    },
    outcome,
    settlement,
    active: () => held() !== undefined,
    legacy: () => clearTimeout(deadline),
    prepare: (input) => {
      const current = held()
      if (!current) {
        return false
      }
      updateStructuredAgentSessionPendingSend(current.sessionId, current.clientMessageId, {
        body: structuredAgentSessionSendBody(input.text, input.attachments ?? [], input.skills),
        previewUris: (input.attachments ?? []).map((image) => image.previewUri)
      })
      return true
    },
    send: (target) => {
      const current = held()
      sent = true
      reservations.delete(entry.clientMessageId)
      clearTimeout(deadline)
      const sending = current ? dispatchStructuredAgentSessionSend(current, target) : null
      if (sending) {
        void sending.settlement.then(settleReservation)
      }
      return sending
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
            settleRecorded(pending, result.submission, 'reply', result.cursor)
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
  cursor?: AgentJournalCursor | null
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
      structuredAgentSessionReadCoversSend(cursor, entry.recordedCursor)
    ) {
      finish(entry, 'recorded', undefined, entry.recordedDisposition)
    } else if (submission) {
      settleRecorded(entry, submission, 'journal')
    }
  }
}

/** Stop returns unissued sends silently; issued requests settle from their answer without retry. */
export function stopStructuredAgentSessionSends(sessionId: string): void {
  for (const entry of getStructuredAgentSessionPendingSends(sessionId)) {
    stopStructuredAgentSessionPendingSend(sessionId, entry.clientMessageId)
  }
}

export function dropStructuredAgentSessionSends(sessionId: string): void {
  for (const entry of getStructuredAgentSessionPendingSends(sessionId)) {
    const runtime = runtimes.get(entry.clientMessageId)
    reservations.get(entry.clientMessageId)?.drop()
    runtime?.abort.abort()
    if (runtime) {
      runtime.activity.settle(false)
      clearTimeout(runtime.deadline)
      runtimes.delete(entry.clientMessageId)
      runtime.resolve({ outcome: 'dropped' })
    }
  }
  clearStructuredAgentSessionUploadChain(sessionId)
  forgetStructuredAgentSessionFence(sessionId)
  clearStructuredAgentSessionPendingSends(sessionId)
}

export function resetStructuredAgentSessionSendsForTests(): void {
  resetStructuredAgentSessionReadOwnersForTests()
  for (const sessionId of structuredAgentSessionsWithPendingSends()) {
    publishStructuredAgentSessionSends(sessionId, { holds: 0 })
    dropStructuredAgentSessionSends(sessionId)
  }
  resetStructuredAgentSessionFencesForTests()
}
