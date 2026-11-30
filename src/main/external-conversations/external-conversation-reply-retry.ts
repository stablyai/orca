// Bounded automatic retries of connector requests a transient failure would otherwise end: a send
// a start timeout or a restart rejected before the agent got it, and a turn a restart cut that no
// continuation took. Each is decided from the journal's typed evidence, never its text.
import { createHash } from 'node:crypto'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../shared/agent-session/journal/agent-session-journal-types'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import {
  readAgentSessionFailureFact,
  type AgentSessionFailureKind
} from '../../shared/agent-session/failures/agent-session-failure'

/** Rejections that end a send while its agent was starting or Orca was restarting: never the
 *  request's own fault, so the same message may go again once the agent provably never got it. */
const RESENDABLE_REJECTIONS: ReadonlySet<AgentSessionFailureKind> = new Set([
  'startFailed',
  'providerStartFailed',
  'hostStopped',
  'hostRestarted',
  'restartFailed',
  'notDelivered'
])

/** Waits before each automatic attempt, from the failure it follows. The failures this covers come
 *  from an overloaded or restarting host, which seconds do not cure. */
export const CONNECTOR_RETRY_DELAYS_MS: readonly number[] = [60_000, 300_000]
/** No attempt starts later than this after the failure it follows, so neither a restart loop nor a
 *  send that throws before it is recorded can keep retrying. */
export const CONNECTOR_RETRY_WINDOW_MS = 30 * 60_000

/** What an owed retry does: send the kept card again, or continue the cut turn. */
export type ConnectorRetry =
  | { kind: 'card'; cardId: string; attempt: number; dueAt: number }
  | { kind: 'continue'; cutTurnId: string; attempt: number; dueAt: number }

/** Why recovery would end a row: a rejected send, or a restart cut with what it last read. */
export type ConnectorRetryCause =
  | { kind: 'rejected'; submission: AgentJournalSubmission }
  | { kind: 'cut'; cutTurnId: string; since: number }

export type ConnectorRetryEvidence = {
  submissions: readonly AgentJournalSubmission[]
  items: readonly AgentJournalRenderItem[]
}

/** The agent provably never received this send: its host recorded the handover as owed and never
 *  made it, or recorded that it never reached the agent. */
export function neverReachedAgent(submission: AgentJournalSubmission): boolean {
  return (
    (submission.handoverRecorded === true && submission.handedOverAt === undefined) ||
    readAgentSessionFailureFact(submission.rejection)?.neverReachedAgent === true
  )
}

const due = (attempt: number, since: number, now: number): number | null => {
  const delay = CONNECTOR_RETRY_DELAYS_MS[attempt]
  return delay === undefined || now > since + CONNECTOR_RETRY_WINDOW_MS ? null : since + delay
}

/** What a row waits on: a retry, or (`waits`) a handoff of its card already on its way, whose turn
 *  fills the row. Null: its end is final. */
export type ConnectorRetryVerdict = ConnectorRetry | 'waits' | null

/** The retry a rejected card owes: its later handoffs count as attempts, and the newest decides. */
function cardRetry(
  submission: AgentJournalSubmission,
  evidence: ConnectorRetryEvidence,
  now: number
): ConnectorRetryVerdict {
  const cardId = submission.keptAsQueuedMessageId
  if (cardId === undefined) {
    return null
  }
  const handoffs = evidence.submissions
    .filter((candidate) => candidate.queuedMessageId === cardId)
    .sort((a, b) => a.submittedAt - b.submittedAt)
  const latest = handoffs.at(-1) ?? submission
  if (latest.dispatchState === 'pending' || latest.dispatchState === 'accepted') {
    return 'waits'
  }
  const kind = readAgentSessionFailureFact(latest.rejection)?.kind
  if (
    latest.dispatchState !== 'rejected' ||
    kind === undefined ||
    !RESENDABLE_REJECTIONS.has(kind) ||
    !neverReachedAgent(latest)
  ) {
    return null
  }
  const dueAt = due(handoffs.length, latest.resolvedAt ?? latest.submittedAt, now)
  return dueAt === null ? null : { kind: 'card', cardId, attempt: handoffs.length, dueAt }
}

/** Automatic continuations already sent for this request: each claim that names its delivery. */
function continuationsOf(row: JournalConnectorReplyRow, items: readonly AgentJournalRenderItem[]) {
  return items.filter(
    (item) =>
      item.body.kind === 'message' &&
      item.body.connectorClaim?.origin.some(
        (stamp) =>
          stamp.account === row.account &&
          (stamp.deliveryId === row.deliveryId || stamp.carried?.includes(row.deliveryId) === true)
      ) === true
  ).length
}

/** The retry this row owes for what would end it, or null when that end is final. */
export function connectorRetryOf(
  row: JournalConnectorReplyRow,
  cause: ConnectorRetryCause,
  evidence: ConnectorRetryEvidence,
  options: { now: number; continueCuts: boolean }
): ConnectorRetryVerdict {
  if (cause.kind === 'rejected') {
    return cardRetry(cause.submission, evidence, options.now)
  }
  if (!options.continueCuts) {
    return null
  }
  // The launch's own continuation counts too: a request is continued at most this many times.
  const attempt = continuationsOf(row, evidence.items)
  const dueAt = due(attempt, cause.since, options.now)
  return dueAt === null
    ? null
    : { kind: 'continue', cutTurnId: cause.cutTurnId, attempt, dueAt }
}

/** One operation id per request, action and attempt: a send whose answer was lost replays its
 *  receipt instead of sending again. Shaped like the host's other dated operation ids. */
export function connectorRetryOperationId(sessionId: string, retry: ConnectorRetry): string {
  const subject = retry.kind === 'card' ? retry.cardId : retry.cutTurnId
  const hash = createHash('sha256')
    .update(JSON.stringify(['connector-retry', sessionId, retry.kind, subject, retry.attempt]))
    .digest('hex')
    .slice(0, 32)
  return `${Math.trunc(retry.dueAt).toString().padStart(13, '0')}-${hash}`
}
