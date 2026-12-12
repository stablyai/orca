import type { AgentJournalCursor } from '../../../../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalSubmission } from '../../../../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  agentSessionWriteNoticeParts,
  agentSessionWriteNotDoneParts
} from '../../../../../../../shared/agent-session/failures/agent-session-refusal-notice'
import type { AgentSessionWriteNoticePart } from '../../../../../../../shared/agent-session/failures/agent-session-write-notice-copy'
import type { AgentSessionWriteFailure } from '../../../../../../../shared/agent-session/failures/agent-session-write-failure'
import { dispatchWasWithdrawn } from '../../../../../../../shared/agent-session/requests/structured-agent-session-dispatch-rejection'
import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { agentSessionWriteNoticeText } from '../../../messages/notices/agent-session-write-notice-text'
import { getStructuredAgentSessionReadOwner } from '../read/structured-agent-session-read-owner'
import { nativeChatRewindReasonCopy } from '../../../messages/actions/native-chat-rewind-copy'
import { handBackStructuredAgentSessionMessage } from './structured-agent-session-message-hand-back'
import {
  findStructuredAgentSessionPendingSend,
  getStructuredAgentSessionPendingSends,
  publishStructuredAgentSessionSends,
  structuredAgentSessionsWithPendingSends,
  structuredAgentSessionSendsWatched,
  updateStructuredAgentSessionPendingSend,
  type StructuredAgentSessionPendingSend
} from './structured-agent-session-pending-sends'

import {
  discardUnissuedStructuredUpload,
  hasUnissuedStructuredUploadCheckpoint,
  releaseUnissuedStructuredUploadCheckpoints,
  discardUploadCheckpointAfterDraftWrite
} from './structured-agent-session-upload-checkpoint'

export const STRUCTURED_AGENT_SESSION_SEND_BUDGET_MS = 30_000

export type StructuredAgentSessionSendOutcome = 'recorded' | 'returned' | 'unconfirmed' | 'dropped'
export type StructuredAgentSessionSendDisposition = 'queued' | 'dispatched'
export type StructuredAgentSessionSendSettlement = {
  outcome: StructuredAgentSessionSendOutcome
  disposition?: StructuredAgentSessionSendDisposition
}

type SendRuntime = {
  activity: ReturnType<ReturnType<typeof getStructuredAgentSessionReadOwner>['trackSend']>
  target: RuntimeClientTarget
  abort: AbortController
  deadline: ReturnType<typeof setTimeout>
  settlement: Promise<StructuredAgentSessionSendSettlement>
  resolve: (settlement: StructuredAgentSessionSendSettlement) => void
}

export type PendingSendReservation = {
  stop: (reason?: 'dismiss' | 'stop') => void
  drop: () => void
  settlement: Promise<StructuredAgentSessionSendSettlement>
  retry?: () => void
  cancel?: (reason: 'dismiss' | 'stop' | 'drop') => void
}

export const runtimes = new Map<string, SendRuntime>()
export const reservations = new Map<string, PendingSendReservation>()

export function pendingStructuredAgentSessionSendSettlement(
  clientMessageId: string
): Promise<StructuredAgentSessionSendSettlement> | null {
  return (
    runtimes.get(clientMessageId)?.settlement ??
    reservations.get(clientMessageId)?.settlement ??
    null
  )
}

/** Stop one unissued pending send silently; returns true if cancelled before reaching the host. */
export function stopStructuredAgentSessionPendingSend(
  sessionId: string,
  clientMessageId: string
): boolean {
  const entry = findStructuredAgentSessionPendingSend(sessionId, clientMessageId)
  if (!entry) {
    return false
  }
  const runtime = runtimes.get(clientMessageId)
  if (!runtime) {
    const reservation = reservations.get(clientMessageId)
    if (!reservation) {
      return false
    }
    reservation.stop()
    return true
  }
  if (!entry.issued) {
    runtime.abort.abort()
    handBack(entry, null)
    return true
  }
  return false
}

/** Return composer-owned uploads that cannot have reached the agent. */
export function returnUnissuedStructuredAgentSessionUploads(): void {
  for (const sessionId of structuredAgentSessionsWithPendingSends()) {
    for (const entry of getStructuredAgentSessionPendingSends(sessionId)) {
      if (hasUnissuedStructuredUploadCheckpoint(entry.clientMessageId)) {
        stopStructuredAgentSessionPendingSend(sessionId, entry.clientMessageId)
      }
    }
  }
  releaseUnissuedStructuredUploadCheckpoints()
}

export function finish(
  entry: StructuredAgentSessionPendingSend,
  outcome: StructuredAgentSessionSendOutcome,
  keep?: Partial<StructuredAgentSessionPendingSend>,
  disposition?: StructuredAgentSessionSendDisposition
): void {
  const runtime = runtimes.get(entry.clientMessageId)
  if (runtime) {
    runtime.activity.settle(false)
    clearTimeout(runtime.deadline)
    runtimes.delete(entry.clientMessageId)
    runtime.resolve({ outcome, ...(disposition ? { disposition } : {}) })
  }
  updateStructuredAgentSessionPendingSend(entry.sessionId, entry.clientMessageId, keep ?? null)
}

function returnToComposer(
  entry: StructuredAgentSessionPendingSend,
  expiredUploadIds?: ReadonlySet<string>
): boolean {
  try {
    return handBackStructuredAgentSessionMessage(
      entry.sessionId,
      entry.clientMessageId,
      entry.body,
      entry.imageConnectionIds,
      expiredUploadIds,
      entry.replyCustody?.()
    )
  } catch (error) {
    console.error('[native-chat-send] a message could not be put back in the composer', error)
    return false
  }
}

export function handBack(
  entry: StructuredAgentSessionPendingSend,
  notice: readonly AgentSessionWriteNoticePart[] | null,
  expiredUploadIds?: ReadonlySet<string>
): StructuredAgentSessionSendOutcome {
  let outcome: StructuredAgentSessionSendOutcome = 'returned'
  try {
    if (entry.callerKeepsText) {
      return outcome
    }
    const durable = returnToComposer(entry, expiredUploadIds)
    if (durable) {
      discardUnissuedStructuredUpload(entry.clientMessageId)
    } else {
      discardUploadCheckpointAfterDraftWrite(entry)
      outcome = 'dropped'
    }
    const parts = durable ? notice : [...(notice ?? []), 'messageNotSaved' as const]
    if (parts?.length) {
      publishStructuredAgentSessionSends(entry.sessionId, {
        notice: agentSessionWriteNoticeText(parts)
      })
    }
    return outcome
  } finally {
    finish(entry, outcome)
  }
}

export function retainUnconfirmed(entry: StructuredAgentSessionPendingSend): void {
  finish(entry, 'unconfirmed', { phase: 'unconfirmed' })
}

/** Settled by the host's answer, from the send's own reply or the journal, whichever comes first. */
export function settleRecorded(
  entry: StructuredAgentSessionPendingSend,
  submission: AgentJournalSubmission | null,
  from: 'reply' | 'journal',
  cursor?: AgentJournalCursor | null
): void {
  const disposition: StructuredAgentSessionSendDisposition = submission ? 'dispatched' : 'queued'
  // Stop-withdrawn messages stay in host history; otherwise retain recorded echoes until rows catch up with replies.
  const keep =
    from === 'reply' &&
    !(submission && dispatchWasWithdrawn(submission)) &&
    structuredAgentSessionSendsWatched(entry.sessionId)
  finish(
    entry,
    'recorded',
    keep
      ? {
          phase: 'recorded',
          recordedDisposition: disposition,
          issued: true,
          ...(cursor ? { recordedCursor: cursor } : {})
        }
      : undefined,
    disposition
  )
}

/** Unconfirmed rewind blocks sends until the host checks it again; use the rewind-specific refusal words. */
function refusedSendParts(failure: AgentSessionWriteFailure): AgentSessionWriteNoticePart[] {
  return failure.kind === 'refused' && failure.details?.reason === 'rewindUnconfirmed'
    ? [
        { text: nativeChatRewindReasonCopy('outcome-unknown') },
        ...agentSessionWriteNotDoneParts('composer-send')
      ]
    : agentSessionWriteNoticeParts(failure, 'composer-send')
}

/** Return a refused message, marking any image the host said expired. */
export function handBackRefused(
  entry: StructuredAgentSessionPendingSend,
  failure: AgentSessionWriteFailure
): void {
  const expired =
    failure.kind === 'refused' && failure.code === 'agent_session_operation_invalid'
      ? failure.details?.expiredAttachments
      : undefined
  handBack(
    entry,
    refusedSendParts(failure),
    expired && new Set(expired.map(({ uploadId }) => uploadId))
  )
}

function onDeadline(sessionId: string, clientMessageId: string): void {
  const entry = findStructuredAgentSessionPendingSend(sessionId, clientMessageId)
  if (!entry || entry.phase === 'recorded') {
    return
  }
  runtimes.get(clientMessageId)?.abort.abort()
  if (entry.issued) {
    retainUnconfirmed(entry)
  } else {
    handBack(entry, ['unreachable', ...agentSessionWriteNotDoneParts('composer-send')])
  }
}

export type StructuredAgentSessionSent = {
  clientMessageId: string
  outcome: Promise<StructuredAgentSessionSendOutcome>
  settlement: Promise<StructuredAgentSessionSendSettlement>
}

export function beginSend(
  entry: StructuredAgentSessionPendingSend,
  target: RuntimeClientTarget,
  budgetMs = STRUCTURED_AGENT_SESSION_SEND_BUDGET_MS
): StructuredAgentSessionSent {
  const { clientMessageId, sessionId } = entry
  const owner = getStructuredAgentSessionReadOwner(sessionId, target)
  const activity = owner.trackSend(clientMessageId)
  const afterSequence = getStructuredAgentSessionPendingSends(sessionId).reduce<number | undefined>(
    (max, item) =>
      item.recordedCursor !== undefined
        ? max === undefined
          ? item.recordedCursor.sequence
          : Math.max(max, item.recordedCursor.sequence)
        : max,
    owner.getSnapshot().state.cursor?.sequence
  )
  updateStructuredAgentSessionPendingSend(sessionId, clientMessageId, { afterSequence })
  const { promise: settlement, resolve } =
    Promise.withResolvers<StructuredAgentSessionSendSettlement>()
  runtimes.set(clientMessageId, {
    activity,
    target,
    abort: new AbortController(),
    deadline: setTimeout(() => onDeadline(sessionId, clientMessageId), budgetMs),
    settlement,
    resolve
  })
  return { clientMessageId, outcome: settlement.then((result) => result.outcome), settlement }
}
