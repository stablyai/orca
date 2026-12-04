import type Database from '../../sqlite/sync-database'
import { refuse } from '../../../shared/agent-session/failures/agent-session-wire-refusals'
import { readAgentJournalTurn } from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import { hasJournalLiveEditHold } from './journal-domain-edit-leases'
import { journalWaitingCardsCoverage } from './database/journal-waiting-cards-index'
import { journalDomainNewestTurn } from './journal-domain-input-populations'
import { nextJournalDomainQueueCard } from './journal-domain-submission-consume'
import { journalDomainSubmission } from './journal-domain-status-inputs'
import { readJournalDomainUserStopInForce } from './journal-domain-queue-reads'
import type { JournalSqlScope } from './journal-sql-scope'
import type { JournalWriterHostFacts } from './journal-writer-host-facts'

/** Shared PK + journal_submission_head lookup for non-rejected current tagged submissions. */
export function findJournalSubmissionWithTag(
  db: Database.Database,
  scope: Pick<JournalSqlScope, 'prefix'>,
  fingerprint: string,
  tag: string
) {
  return db
    .prepare(`SELECT t.message_id
    FROM journal_submission_tags t
    JOIN journal_submission_attempts a INDEXED BY journal_submission_head
      ON a.session_id=t.session_id AND a.epoch=t.epoch AND a.message_id=t.message_id
    WHERE t.session_id=? AND t.epoch=? AND t.fingerprint=? AND t.tag=?
      AND a.current=1 AND a.dispatch_state<>'rejected'
    LIMIT 1`)
    .get(...scope.prefix, fingerprint, tag)
}

function hasJournalSubmissionSentAfter(
  db: Database.Database,
  scope: Pick<JournalSqlScope, 'prefix'>,
  sequence: number
): boolean {
  return (
    db
      .prepare(`SELECT 1 FROM journal_submission_attempts
      INDEXED BY journal_submission_non_refused
      WHERE session_id=? AND epoch=? AND current=1 AND accepted_sequence IS NOT NULL
      AND dispatch_state<>'rejected' AND accepted_sequence>? LIMIT 1`)
      .get(...scope.prefix, sequence) !== undefined
  )
}

export function hasJournalUnresumedUserStop(
  db: Database.Database,
  scope: JournalSqlScope
): boolean {
  const userStop = readJournalDomainUserStopInForce(db, scope)
  return userStop !== null && !hasJournalSubmissionSentAfter(db, scope, userStop.sequence)
}

/** Single-snapshot check: verifies the failed turn is still newest, unsuperseded by later sends, and not user-stopped. */
export function isJournalFailedTurnStillLive(
  db: Database.Database,
  scope: JournalSqlScope,
  turnItemId: string
): boolean {
  const row = db
    .prepare(
      `SELECT sequence, payload_json FROM journal_items WHERE session_id=? AND epoch=? AND item_id=?`
    )
    .get(...scope.prefix, turnItemId)
  if (!row) {
    return false
  }
  const turn = readAgentJournalTurn(scope.decode<AgentJournalRenderItem>(row.payload_json).body)
  if (
    turn?.state !== 'completed' ||
    turn.outcome !== 'failure' ||
    journalDomainNewestTurn(scope)?.turnId !== turn.turnId ||
    hasJournalSubmissionSentAfter(db, scope, Number(row.sequence))
  ) {
    return false
  }
  return !hasJournalUnresumedUserStop(db, scope)
}

/** Atomic writer-side check: verifies tag unused and target failed turn is still newest, unsuperseded, and not user-stopped. */
export function isJournalTaggedContinuationAdmissible(
  db: Database.Database,
  scope: JournalSqlScope,
  input: {
    payloadFingerprint: string
    submissionTag?: string
    knownNonUsageLimitTurnItemId?: string
  }
): boolean {
  if (
    input.submissionTag !== undefined &&
    findJournalSubmissionWithTag(db, scope, input.payloadFingerprint, input.submissionTag)
  ) {
    return false
  }
  if (input.knownNonUsageLimitTurnItemId === undefined) {
    return true
  }
  return isJournalFailedTurnStillLive(db, scope, input.knownNonUsageLimitTurnItemId)
}

export const taggedContinuationConflictRefusal = () => ({
  kind: 'refused' as const,
  refusal: refuse(
    'agent_session_conflict',
    { reason: 'claimConflicted' },
    'A queued message blocks continuation without waking the worker.'
  )
})

/** Checks live-fence owed sends with exactness under fence upgrades and O(1) skips over settled/legacy history. */
export function hasJournalTaggedContinuationWork(
  db: Database.Database,
  scope: JournalSqlScope,
  work: {
    activeTurnId(): string | null
    liveFence: number | null
    owesSend(submission: AgentJournalSubmission): boolean
  },
  send: {
    continuingUnadmitted: readonly string[]
    finalizing: readonly string[]
    handingOver?: readonly string[]
    child?: { heldSends?: readonly string[] } | null
  }
): boolean {
  if (work.activeTurnId() !== null) {
    return true
  }
  const hasExplicit = (ids: readonly string[] | undefined) =>
    Boolean(
      ids?.some((id) => {
        const sub = journalDomainSubmission(scope, id)
        return sub !== undefined && work.owesSend(sub)
      })
    )
  if (hasExplicit(send.continuingUnadmitted) || hasExplicit(send.finalizing)) {
    return true
  }
  if (work.liveFence === null) {
    return false
  }
  const owesDecoded = (payloadJson: unknown) => {
    const sub = scope.decode<AgentJournalSubmission>(payloadJson)
    return sub !== undefined && work.owesSend(sub)
  }
  const pendingRows = db
    .prepare(
      `SELECT payload_json FROM journal_submission_attempts
       INDEXED BY journal_submission_sending
       WHERE session_id=? AND epoch=? AND current=1
         AND dispatch_state='pending' AND (queued=1 OR dispatch_fence>=?)`
    )
    .all(...scope.prefix, work.liveFence)
  if (pendingRows.some((row) => owesDecoded(row.payload_json))) {
    return true
  }
  // When live child evidence lists held sends, no other non-pending row can satisfy work.owesSend.
  if (send.child?.heldSends !== undefined) {
    return hasExplicit(send.child.heldSends) || hasExplicit(send.handingOver)
  }
  // Intersect recovery unknowns with dispatch_fence >= liveFence in lockstep: exact and O(min(|recovery|, |liveFence|)).
  const recoveryIter = db
    .prepare(
      `SELECT dispatch_state, dispatch_fence, payload_json FROM journal_submission_attempts
       INDEXED BY journal_submission_recovery
       WHERE session_id=? AND epoch=? AND current=1
         AND (dispatch_state='pending' OR (dispatch_state='unknown' AND recovered=0))
       ORDER BY ordinal DESC, message_id DESC`
    )
    .iterate(...scope.prefix)
  const fenceIter = db
    .prepare(
      `SELECT dispatch_state, recovered, payload_json FROM journal_submission_attempts
       INDEXED BY journal_submission_latest_fence
       WHERE session_id=? AND epoch=? AND current=1 AND dispatch_fence>=?`
    )
    .iterate(...scope.prefix, work.liveFence)
  try {
    for (;;) {
      const rec = recoveryIter.next()
      if (rec.done) {
        return false
      }
      if (
        rec.value.dispatch_state === 'unknown' &&
        Number(rec.value.dispatch_fence) >= work.liveFence &&
        owesDecoded(rec.value.payload_json)
      ) {
        return true
      }
      const fence = fenceIter.next()
      if (fence.done) {
        return false
      }
      if (
        fence.value.dispatch_state === 'unknown' &&
        Number(fence.value.recovered) === 0 &&
        owesDecoded(fence.value.payload_json)
      ) {
        return true
      }
    }
  } finally {
    recoveryIter.return?.()
    fenceIter.return?.()
  }
}

export function evaluateTaggedContinuationAdmission(
  db: Database.Database,
  scope: JournalSqlScope,
  savedAt: number,
  input: {
    payloadFingerprint: string
    submissionTag?: string
    knownNonUsageLimitTurnItemId?: string
    targetSelection?: unknown
  },
  eligibility: {
    prompts: readonly unknown[]
    pending: unknown
    work: {
      activeTurnId(): string | null
      liveFence: number | null
      owesSend(submission: AgentJournalSubmission): boolean
    }
  },
  facts: Pick<JournalWriterHostFacts, 'reopenFloor' | 'mail' | 'noWaitingCards'> & {
    send: {
      continuingUnadmitted: readonly string[]
      finalizing: readonly string[]
      handingOver?: readonly string[]
      child?: { heldSends?: readonly string[] } | null
    }
  }
) {
  if (
    eligibility.prompts.length > 0 ||
    !isJournalTaggedContinuationAdmissible(db, scope, input) ||
    Boolean(eligibility.pending) ||
    Boolean(input.targetSelection) ||
    hasJournalTaggedContinuationWork(db, scope, eligibility.work, facts.send)
  ) {
    return 'superseded' as const
  }
  let selectedCard: { position: number; messageId: string } | undefined
  let queueBlocksWithoutWaking = false
  if (!facts.noWaitingCards) {
    const coverage = journalWaitingCardsCoverage(db, scope.sessionId, scope.epoch)
    if (coverage.kind === 'none') {
      return taggedContinuationConflictRefusal()
    }
    const next = nextJournalDomainQueueCard(db, scope, {
      reopenFloor: facts.reopenFloor ?? null,
      now: savedAt,
      automatic: false,
      steer: false,
      mail: facts.mail,
      waitingOnly: true,
      ...(coverage.kind === 'prefix' ? { throughCursor: coverage } : {}),
      ...(input.knownNonUsageLimitTurnItemId !== undefined
        ? { knownNonUsageLimitTurnItemId: input.knownNonUsageLimitTurnItemId }
        : {})
    })
    if (next.kind === 'needs-custody') {
      return next
    }
    if (next.card === null && coverage.kind === 'prefix') {
      return taggedContinuationConflictRefusal()
    }
    selectedCard = next.card ?? undefined
    queueBlocksWithoutWaking =
      next.card !== null && (next.editHeld === true || next.owed === 'stale')
  }
  if (queueBlocksWithoutWaking || hasJournalLiveEditHold(db, scope, savedAt, selectedCard)) {
    return taggedContinuationConflictRefusal()
  }
  return selectedCard ? ('superseded' as const) : null
}
