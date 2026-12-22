import { setTimeout as delay } from 'node:timers/promises'
import type { AgentJournalCursor } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import type { SqlAgentSessionJournal } from './journal-sql-store'
import {
  copyJournalCurrentWorkAuthority,
  sameJournalCurrentWorkAuthority,
  type JournalCurrentWorkAuthority
} from './journal-observer-read'
import type { JournalWorkRead, JournalWorkAnswer, JournalSqlWorkResult } from './journal-work-read'
import { sameJournalCursor } from './replay/journal-cursor'
import { AgentSessionJournalError } from './writing/journal-write-guards'
import type { JournalDomainHistoryWork } from './journal-domain-history-page'

type WorkAnswerJournal = Pick<
  SqlAgentSessionJournal,
  'isClosed' | 'cursor' | 'physicalCursor' | 'observationHandle' | 'openingCursor'
> & {
  identity?: SqlAgentSessionJournal['identity']
  reads: Pick<SqlAgentSessionJournal['reads'], 'queue' | 'work'>
}

export type JournalLivePosition = {
  cursor: AgentJournalCursor
  physicalCursor: AgentJournalCursor
  handle: string
  openedThrough: AgentJournalCursor
}

const UNCHANGED_MISMATCH_RETRY_DELAYS_MS = [0, 5, 15] as const

export function captureJournalLivePosition(journal: WorkAnswerJournal): JournalLivePosition {
  const c = (cursor: AgentJournalCursor) => ({ epoch: cursor.epoch, sequence: cursor.sequence })
  return {
    cursor: c(journal.cursor()),
    physicalCursor: c(journal.physicalCursor()),
    handle: journal.observationHandle(),
    openedThrough: c(journal.openingCursor())
  }
}

export function sameJournalLivePosition(
  left: JournalLivePosition,
  right: JournalLivePosition
): boolean {
  return (
    sameJournalCursor(left.cursor, right.cursor) &&
    sameJournalCursor(left.physicalCursor, right.physicalCursor) &&
    left.handle === right.handle &&
    sameJournalCursor(left.openedThrough, right.openedThrough)
  )
}

export function classifyJournalSqlReadOutcome<
  A extends { handle: string; openedThrough: AgentJournalCursor }
>(args: {
  journal: WorkAnswerJournal
  before: JournalLivePosition
  beforeAuthority: A
  liveAuthority: A | null
  answer: { cursor: AgentJournalCursor; physicalCursor: AgentJournalCursor; authority: A }
  sameAuthority: (left: A, right: A) => boolean
  extraLiveUnchanged?: boolean
}): 'current' | 'live_changed' | 'diverged' {
  const { journal, before, beforeAuthority, liveAuthority, answer, sameAuthority } = args
  const liveUnchanged =
    !journal.isClosed &&
    liveAuthority !== null &&
    (args.extraLiveUnchanged ?? true) &&
    sameJournalLivePosition(captureJournalLivePosition(journal), before) &&
    sameAuthority(liveAuthority, beforeAuthority)
  if (!liveUnchanged) {
    return 'live_changed'
  }
  const answerCurrent =
    sameJournalCursor(answer.cursor, before.cursor) &&
    sameJournalCursor(answer.physicalCursor, before.physicalCursor) &&
    beforeAuthority.handle === before.handle &&
    sameJournalCursor(beforeAuthority.openedThrough, before.openedThrough) &&
    sameAuthority(answer.authority, beforeAuthority)
  return answerCurrent ? 'current' : 'diverged'
}

export function journalPositionDivergedError(
  sessionId: string,
  expected: { cursor: AgentJournalCursor; physicalCursor: AgentJournalCursor },
  observed: { cursor: AgentJournalCursor; physicalCursor: AgentJournalCursor }
): AgentSessionJournalError {
  if (!sameJournalCursor(observed.cursor, expected.cursor)) {
    return new AgentSessionJournalError(
      'journal_position_diverged',
      `the journal for ${sessionId} is at ${expected.cursor.epoch}:${expected.cursor.sequence} in memory, but the database returned ${observed.cursor.epoch}:${observed.cursor.sequence}`
    )
  }
  if (!sameJournalCursor(observed.physicalCursor, expected.physicalCursor)) {
    return new AgentSessionJournalError(
      'journal_position_diverged',
      `the journal physical position for ${sessionId} is at ${expected.physicalCursor.epoch}:${expected.physicalCursor.sequence} in memory, but the database returned ${observed.physicalCursor.epoch}:${observed.physicalCursor.sequence}`
    )
  }
  return new AgentSessionJournalError(
    'journal_position_diverged',
    `the journal work reader for ${sessionId} returned mismatched authority at ${expected.cursor.epoch}:${expected.cursor.sequence}`
  )
}

/** Bounds retries when DB answers disagree while live handle state stays pinned (e.g. lost commit ack). */
export class JournalPositionMismatchGuard<A> {
  private consecutiveUnchanged = 0
  private lastMismatch: {
    before: JournalLivePosition
    authority: A
    contextId?: string | null
  } | null = null

  constructor(private readonly sameAuthority: (left: A, right: A) => boolean) {}

  reset(): void {
    this.consecutiveUnchanged = 0
    this.lastMismatch = null
  }

  async onUnchangedMismatch(args: {
    sessionId: string
    before: JournalLivePosition
    authority: A
    contextId?: string | null
    observed: { cursor: AgentJournalCursor; physicalCursor: AgentJournalCursor }
    signal?: AbortSignal
  }): Promise<void> {
    args.signal?.throwIfAborted()
    const { before, authority, contextId } = args
    const prev = this.lastMismatch
    if (
      prev !== null &&
      (!sameJournalLivePosition(prev.before, before) ||
        prev.contextId !== contextId ||
        !this.sameAuthority(prev.authority, authority))
    ) {
      this.consecutiveUnchanged = 0
    }
    this.lastMismatch = { before, authority, contextId }
    const delayMs = UNCHANGED_MISMATCH_RETRY_DELAYS_MS[this.consecutiveUnchanged]
    if (delayMs === undefined) {
      throw journalPositionDivergedError(args.sessionId, before, args.observed)
    }
    this.consecutiveUnchanged += 1
    if (delayMs > 0) {
      await delay(delayMs, undefined, args.signal ? { signal: args.signal } : undefined).catch(
        (error: unknown) => {
          throw args.signal?.aborted ? (args.signal.reason ?? error) : error
        }
      )
    }
  }
}

/** Compare the worker snapshot with the same finite authority at its held lane position. */
export function journalSqlWorkAnswerIsCurrent(
  journal: WorkAnswerJournal,
  capture: () => JournalCurrentWorkAuthority,
  authority: JournalCurrentWorkAuthority,
  answer: JournalSqlWorkResult
): boolean {
  return (
    !journal.isClosed &&
    sameJournalCursor(answer.cursor, journal.cursor()) &&
    sameJournalCursor(answer.physicalCursor, journal.physicalCursor()) &&
    authority.handle === journal.observationHandle() &&
    sameJournalCursor(authority.openedThrough, journal.openingCursor()) &&
    sameJournalCurrentWorkAuthority(capture(), authority) &&
    sameJournalCurrentWorkAuthority(answer.authority, authority)
  )
}

/** Validate the worker snapshot and live owners before returning action evidence. */
export async function readJournalSqlWorkAnswer<K extends JournalWorkRead['kind']>(
  journal: WorkAnswerJournal,
  capture: () => JournalCurrentWorkAuthority,
  operation: Extract<JournalWorkRead, { kind: K }>,
  signal?: AbortSignal
): Promise<JournalWorkAnswer<K>> {
  const mismatchGuard = new JournalPositionMismatchGuard(sameJournalCurrentWorkAuthority)
  for (;;) {
    const attempt = await readJournalSqlWorkAnswerAttempt(
      journal,
      capture,
      operation,
      undefined,
      signal
    )
    if (attempt.status === 'current') {
      return attempt.value
    }
    if (attempt.status === 'live_changed') {
      mismatchGuard.reset()
      continue
    }
    await mismatchGuard.onUnchangedMismatch({
      sessionId: journal.identity?.sessionId ?? 'unknown',
      before: attempt.before,
      authority: attempt.authority,
      observed: attempt.answer,
      signal
    })
  }
}

/** One request at `authority` (by default the live one); null when the answer no longer matches
 *  live owners or the adopted cursor. Publication reads use this: the change that moved authority
 *  schedules its own redelivery. */
export async function readJournalSqlWorkAnswerOnce<K extends JournalWorkRead['kind']>(
  journal: WorkAnswerJournal,
  capture: () => JournalCurrentWorkAuthority,
  operation: Extract<JournalWorkRead, { kind: K }>,
  at?: JournalCurrentWorkAuthority,
  signal?: AbortSignal
): Promise<JournalWorkAnswer<K> | null> {
  const attempt = await readJournalSqlWorkAnswerAttempt(journal, capture, operation, at, signal)
  return attempt.status === 'current' ? attempt.value : null
}

async function readJournalSqlWorkAnswerAttempt<K extends JournalWorkRead['kind']>(
  journal: WorkAnswerJournal,
  capture: () => JournalCurrentWorkAuthority,
  operation: Extract<JournalWorkRead, { kind: K }>,
  at?: JournalCurrentWorkAuthority,
  signal?: AbortSignal
): Promise<
  | { status: 'current'; value: JournalWorkAnswer<K> }
  | { status: 'live_changed' }
  | {
      status: 'diverged'
      before: JournalLivePosition
      authority: JournalCurrentWorkAuthority
      answer: JournalSqlWorkResult
    }
> {
  signal?.throwIfAborted()
  if (journal.isClosed) {
    throw new AgentSessionJournalError(
      'journal_closed',
      `the journal for ${journal.identity?.sessionId ?? 'unknown'} is closed`
    )
  }
  const requested: JournalWorkRead = structuredClone(operation)
  const before = captureJournalLivePosition(journal)
  const authority = copyJournalCurrentWorkAuthority(at ?? capture())
  let answer: JournalSqlWorkResult
  if (requested.kind === 'input' && requested.resolved) {
    const queue = await journal.reads.queue({
      kind: 'eligible-input-card',
      authority,
      allowSteer: requested.allowSteer,
      now: requested.now,
      facts: requested.facts,
      resolved: requested.resolved
    })
    if (queue.kind !== 'eligible-input-card' || !queue.work) {
      throw new Error('journal queue reader omitted its resolved work answer')
    }
    answer = queue.work
  } else {
    answer = await journal.reads.work(
      { authority, operation: requested },
      signal ? { signal } : undefined
    )
  }
  const liveAuthority = journal.isClosed ? null : capture()
  const outcome = classifyJournalSqlReadOutcome({
    journal,
    before,
    beforeAuthority: authority,
    liveAuthority,
    answer,
    sameAuthority: sameJournalCurrentWorkAuthority
  })
  if (outcome === 'live_changed') {
    return { status: 'live_changed' }
  }
  if (outcome === 'diverged') {
    return { status: 'diverged', before, authority, answer }
  }
  if (answer.result.kind !== operation.kind) {
    throw new Error(`journal work reader answered ${answer.result.kind} for ${operation.kind}`)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the named result's discriminant was checked above.
  return { status: 'current', value: answer.result as JournalWorkAnswer<K> }
}

export type JournalSqlWorkFrame<T> = {
  answer: JournalSqlWorkResult
  value: T
  /** Whether live authority and the adopted cursor still match this frame. */
  current: () => boolean
}

/** One attempt: the caller's rows and current work from one reader snapshot, validated once
 *  against live authority. `cached` is reused only when the rows' snapshot is its own. Null when
 *  authority moved during the read. */
export async function readJournalSqlWorkFrame<T>(
  journal: WorkAnswerJournal,
  capture: () => JournalCurrentWorkAuthority | null,
  read: (work: JournalDomainHistoryWork) => Promise<{ value: T; work?: JournalSqlWorkResult }>,
  cached?: JournalSqlWorkResult
): Promise<JournalSqlWorkFrame<T> | null> {
  const captured = capture()
  if (!captured) {
    return null
  }
  const authority = copyJournalCurrentWorkAuthority(captured)
  const frame = await read({
    read: { authority, operation: { kind: 'state' } },
    ...(cached
      ? { unlessAt: { cursor: cached.cursor, physicalCursor: cached.physicalCursor } }
      : {})
  })
  const answer = frame.work ?? cached
  if (!answer) {
    return null
  }
  const current = () => {
    const live = capture()
    return live !== null && journalSqlWorkAnswerIsCurrent(journal, () => live, authority, answer)
  }
  return current() ? { answer, value: frame.value, current } : null
}
