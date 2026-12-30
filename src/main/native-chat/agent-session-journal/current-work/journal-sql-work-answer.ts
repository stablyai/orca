import type { SqlAgentSessionJournal } from '../store/journal-sql-store'
import {
  copyJournalCurrentWorkAuthority,
  sameJournalCurrentWorkAuthority,
  type JournalCurrentWorkAuthority
} from '../status/journal-observer-read'
import type { JournalWorkRead, JournalWorkAnswer, JournalSqlWorkResult } from './journal-work-read'
import { sameJournalCursor } from '../replay/journal-cursor'
import { AgentSessionJournalError } from '../writing/journal-write-guards'
import type { JournalDomainHistoryWork } from '../history/journal-domain-history-page'

type WorkAnswerJournal = Pick<
  SqlAgentSessionJournal,
  | 'isClosed'
  | 'identity'
  | 'reads'
  | 'cursor'
  | 'physicalCursor'
  | 'observationHandle'
  | 'commitsInFlight'
  | 'openingCursor'
>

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

/** Throws when an answer is at a position this handle can never adopt, so retrying cannot end:
 *  no commit is in flight and the handle did not move since `asked`. A commit whose acknowledgement
 *  was lost leaves this. */
export function assertJournalPositionReachable(
  journal: Pick<
    WorkAnswerJournal,
    'isClosed' | 'identity' | 'commitsInFlight' | 'cursor' | 'physicalCursor'
  >,
  asked: JournalPosition,
  answer: JournalPosition
): void {
  const now = journalPosition(journal)
  if (
    journal.isClosed ||
    journal.commitsInFlight > 0 ||
    !sameJournalPosition(asked, now) ||
    sameJournalPosition(answer, now)
  ) {
    return
  }
  throw new AgentSessionJournalError(
    'journal_position_lost',
    `the journal for ${journal.identity.sessionId} moved without its open handle`
  )
}

type JournalPosition = Pick<JournalSqlWorkResult, 'cursor' | 'physicalCursor'>

export function journalPosition(
  journal: Pick<WorkAnswerJournal, 'cursor' | 'physicalCursor'>
): JournalPosition {
  return { cursor: journal.cursor(), physicalCursor: journal.physicalCursor() }
}

function sameJournalPosition(a: JournalPosition, b: JournalPosition): boolean {
  return (
    sameJournalCursor(a.cursor, b.cursor) && sameJournalCursor(a.physicalCursor, b.physicalCursor)
  )
}

/** Validate the worker snapshot and live owners before returning action evidence. */
export async function readJournalSqlWorkAnswer<K extends JournalWorkRead['kind']>(
  journal: WorkAnswerJournal,
  capture: () => JournalCurrentWorkAuthority,
  operation: Extract<JournalWorkRead, { kind: K }>,
  signal?: AbortSignal
): Promise<JournalWorkAnswer<K>> {
  for (;;) {
    if (signal?.aborted) {
      throw signal.reason ?? new Error('journal work read aborted')
    }
    const asked = journalPosition(journal)
    const attempt = await attemptJournalSqlWorkAnswer(
      journal,
      capture,
      operation,
      undefined,
      signal
    )
    if ('result' in attempt) {
      return attempt.result
    }
    assertJournalPositionReachable(journal, asked, attempt.stale)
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
  const attempt = await attemptJournalSqlWorkAnswer(journal, capture, operation, at, signal)
  return 'result' in attempt ? attempt.result : null
}

async function attemptJournalSqlWorkAnswer<K extends JournalWorkRead['kind']>(
  journal: WorkAnswerJournal,
  capture: () => JournalCurrentWorkAuthority,
  operation: Extract<JournalWorkRead, { kind: K }>,
  at: JournalCurrentWorkAuthority | undefined,
  signal: AbortSignal | undefined
): Promise<{ result: JournalWorkAnswer<K> } | { stale: JournalSqlWorkResult }> {
  if (signal?.aborted) {
    throw signal.reason ?? new Error('journal work read aborted')
  }
  if (journal.isClosed) {
    throw new AgentSessionJournalError(
      'journal_closed',
      `the journal for ${journal.identity.sessionId} is closed`
    )
  }
  const requested: JournalWorkRead = structuredClone(operation)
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
  if (!journalSqlWorkAnswerIsCurrent(journal, capture, authority, answer)) {
    return { stale: answer }
  }
  if (answer.result.kind !== operation.kind) {
    throw new Error(`journal work reader answered ${answer.result.kind} for ${operation.kind}`)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the named result's discriminant was checked above.
  return { result: answer.result as JournalWorkAnswer<K> }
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
