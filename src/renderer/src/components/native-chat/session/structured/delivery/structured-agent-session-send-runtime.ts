import { holdAudioForRetry } from './structured-agent-session-audio-retry'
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
import { nativeChatRewindOutcomeUnknownCopy } from '../../../messages/actions/native-chat-rewind-outcome-unknown-copy'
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

export const STRUCTURED_AGENT_SESSION_SEND_BUDGET_MS = 30_000

export type StructuredAgentSessionSendOutcome = 'recorded' | 'returned' | 'unconfirmed' | 'dropped'
export type StructuredAgentSessionSendDisposition = 'queued' | 'dispatched'
export type StructuredAgentSessionSendSettlement = {
  outcome: StructuredAgentSessionSendOutcome
  disposition?: StructuredAgentSessionSendDisposition
}

type SendRuntime = {
  redispatch?: (entry: StructuredAgentSessionPendingSend) => Promise<void>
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
  /** A held recording settles through this when the journal or a discard decides it. */
  resolveHeld?: (settlement: StructuredAgentSessionSendSettlement) => void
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

let uploadTeardownInstalled = false

/** Return unissued upload-backed sends to the composer draft before renderer teardown. */
export function returnUnissuedStructuredAgentSessionUploads(): void {
  for (const sessionId of structuredAgentSessionsWithPendingSends()) {
    for (const entry of getStructuredAgentSessionPendingSends(sessionId)) {
      if (entry.uploadState !== undefined && !entry.issued) {
        try {
          stopStructuredAgentSessionPendingSend(sessionId, entry.clientMessageId)
        } catch (error) {
          console.error('[native-chat-send] an unissued upload could not be returned', error)
        }
      }
    }
  }
}

/** Register once on the first upload-backed send so graceful close/reload keeps unsent drafts. */
export function installStructuredAgentSessionUploadTeardown(): void {
  if (
    uploadTeardownInstalled ||
    typeof window === 'undefined' ||
    typeof window.addEventListener !== 'function'
  ) {
    return
  }
  uploadTeardownInstalled = true
  // pagehide means navigation went ahead; a canceled beforeunload must not stop live uploads.
  window.addEventListener('pagehide', returnUnissuedStructuredAgentSessionUploads)
}

export function resetStructuredAgentSessionUploadTeardownForTests(): void {
  if (
    uploadTeardownInstalled &&
    typeof window !== 'undefined' &&
    typeof window.removeEventListener === 'function'
  ) {
    window.removeEventListener('pagehide', returnUnissuedStructuredAgentSessionUploads)
  }
  uploadTeardownInstalled = false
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
  } else {
    const held = reservations.get(entry.clientMessageId)
    if (held?.resolveHeld) {
      reservations.delete(entry.clientMessageId)
      held.resolveHeld({ outcome, ...(disposition ? { disposition } : {}) })
    }
  }
  updateStructuredAgentSessionPendingSend(entry.sessionId, entry.clientMessageId, keep ?? null)
}

function returnToComposer(
  entry: StructuredAgentSessionPendingSend,
  expiredUploadIds?: ReadonlySet<string>
): boolean {
  try {
    handBackStructuredAgentSessionMessage(
      entry.sessionId,
      entry.clientMessageId,
      entry.body,
      entry.imageConnectionIds,
      expiredUploadIds,
      entry.replyCustody?.()
    )
    return true
  } catch (error) {
    console.error('[native-chat-send] a message could not be put back in the composer', error)
    return false
  }
}

export function handBack(
  entry: StructuredAgentSessionPendingSend,
  notice: readonly AgentSessionWriteNoticePart[] | null,
  expiredUploadIds?: ReadonlySet<string>
): void {
  if (entry.audio && holdAudioForRetry({ runtimes, reservations, beginSend }, entry, notice)) {
    return
  }
  try {
    if (entry.callerKeepsText) {
      return
    }
    const parts: readonly AgentSessionWriteNoticePart[] | null = returnToComposer(
      entry,
      expiredUploadIds
    )
      ? notice
      : [...(notice ?? []), 'messageNotSaved']
    if (parts?.length) {
      publishStructuredAgentSessionSends(entry.sessionId, {
        notice: agentSessionWriteNoticeText(parts)
      })
    }
  } finally {
    // Bookkeeping never holds the chat: whatever the hand-back met, the send ends.
    finish(entry, 'returned')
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
        { text: nativeChatRewindOutcomeUnknownCopy() },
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
  budgetMs = STRUCTURED_AGENT_SESSION_SEND_BUDGET_MS,
  redispatch?: SendRuntime['redispatch']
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
    redispatch,
    activity,
    target,
    abort: new AbortController(),
    deadline: setTimeout(() => onDeadline(sessionId, clientMessageId), budgetMs),
    settlement,
    resolve
  })
  return { clientMessageId, outcome: settlement.then((result) => result.outcome), settlement }
}
