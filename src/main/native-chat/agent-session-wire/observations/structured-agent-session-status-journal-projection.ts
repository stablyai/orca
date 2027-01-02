import {
  copyJournalWorkAuthority,
  copyJournalCurrentWorkAuthority,
  sameJournalWorkAuthority
} from '../../agent-session-journal/status/journal-observer-read'
import {
  assertJournalPositionReachable,
  journalPosition,
  journalSqlWorkAnswerIsCurrent,
  readJournalSqlWorkFrame
} from '../../agent-session-journal/current-work/journal-sql-work-answer'
import type { JournalSqlWorkResult } from '../../agent-session-journal/current-work/journal-work-read'
import type { JournalDomainHistoryWork } from '../../agent-session-journal/history/journal-domain-history-page'
import type { SqlAgentSessionJournal } from '../../agent-session-journal/store/journal-sql-store'
import type { JournalWorkAuthority } from '../../agent-session-journal/status/journal-observer-read'
import { sameJournalCursor } from '../../agent-session-journal/replay/journal-cursor'
import type { AgentJournalCursor } from '#shared/agent-session/journal/agent-session-journal-identity'
import type { JournalLatestStop } from '../../agent-session-journal/context-epochs/journal-stop-turn-end'
import {
  withHostTurnEnd,
  type StructuredAgentSessionJournalProjection,
  type StructuredAgentSessionStatusState,
  type StructuredAgentSessionTurnEndPolicy
} from './structured-agent-session-turn-end-policy'
import {
  StructuredAgentSessionObserverReadGate,
  StructuredAgentSessionWorkReadGate
} from './structured-agent-session-work-read-gate'

export type { StructuredAgentSessionJournalProjection, StructuredAgentSessionStatusState }

type ProjectionEntry =
  | {
      kind: 'full'
      projection: StructuredAgentSessionJournalProjection
      rawState: StructuredAgentSessionStatusState
      botSession: boolean
      physicalCursor: AgentJournalCursor
      savedStop: JournalLatestStop | null
    }
  | { kind: 'work-only'; answer: JournalSqlWorkResult; contextId: string | null }

type CapturedWork = { authority: JournalWorkAuthority; contextId: string | null }

export class StructuredAgentSessionJournalProjections {
  // Key by journal lifetime; task-progress frames must not rescan unchanged conversations.
  private readonly byJournal = new WeakMap<SqlAgentSessionJournal, ProjectionEntry>()
  private readonly pending = new StructuredAgentSessionObserverReadGate()
  private readonly pendingWork = new StructuredAgentSessionWorkReadGate()

  savedStop(
    journal: SqlAgentSessionJournal,
    contextId: string | null
  ): { value: JournalLatestStop | null } | undefined {
    const entry = this.currentEntry(journal)
    return entry?.kind === 'full' && entry.projection.contextId === contextId
      ? { value: entry.savedStop }
      : undefined
  }

  private currentEntry(journal: SqlAgentSessionJournal): ProjectionEntry | undefined {
    const entry = this.byJournal.get(journal)
    const projection = entry?.kind === 'full' ? entry.projection : entry?.answer.cursor
    const authority = entry?.kind === 'full' ? entry.projection.authority : entry?.answer.authority
    const physicalCursor =
      entry?.kind === 'full' ? entry.physicalCursor : entry?.answer.physicalCursor
    return entry &&
      authority &&
      projection &&
      physicalCursor &&
      !journal.isClosed &&
      sameJournalCursor(projection, journal.cursor()) &&
      sameJournalCursor(physicalCursor, journal.physicalCursor()) &&
      authority.handle === journal.observationHandle() &&
      sameJournalCursor(authority.openedThrough, journal.openingCursor())
      ? entry
      : undefined
  }

  currentSql(
    journal: SqlAgentSessionJournal,
    captured: CapturedWork | null,
    turnEnd?: StructuredAgentSessionTurnEndPolicy
  ): StructuredAgentSessionJournalProjection | null {
    const entry = this.currentEntry(journal)
    if (entry?.kind !== 'full' || entry.botSession !== (turnEnd?.botSession === true)) {
      return null
    }
    const prior = entry.projection
    if (
      !captured ||
      !prior.authority ||
      prior.contextId !== captured.contextId ||
      !sameJournalWorkAuthority(prior.authority, captured.authority)
    ) {
      return null
    }
    const nextState = withHostTurnEnd(
      entry.rawState,
      turnEnd?.quietEnd,
      prior.usageLimitCut !== null,
      turnEnd?.askedOwner
    )
    if (nextState.quiet === prior.state.quiet && nextState.askedOwner === prior.state.askedOwner) {
      return prior
    }
    entry.projection = { ...prior, state: nextState }
    return entry.projection
  }

  private currentWorkSql(
    journal: SqlAgentSessionJournal,
    captured: CapturedWork
  ): JournalSqlWorkResult | undefined {
    const authority = copyJournalCurrentWorkAuthority(captured.authority)
    const entry = this.currentEntry(journal)
    const answer: JournalSqlWorkResult | undefined =
      entry?.kind === 'work-only'
        ? entry.contextId === captured.contextId
          ? entry.answer
          : undefined
        : entry?.projection.work &&
            entry.projection.contextId === captured.contextId &&
            entry.projection.authority
          ? {
              cursor: { epoch: entry.projection.epoch, sequence: entry.projection.sequence },
              physicalCursor: entry.physicalCursor,
              authority: copyJournalCurrentWorkAuthority(entry.projection.authority),
              result: { kind: 'state', state: entry.projection.work }
            }
          : undefined
    return answer &&
      journalSqlWorkAnswerIsCurrent(journal, () => captured.authority, authority, answer)
      ? answer
      : undefined
  }

  /** Narrow work and full status occupy the same validated per-journal entry. */
  async readWorkSql(
    journal: SqlAgentSessionJournal,
    capture: () => CapturedWork | null,
    signal?: AbortSignal
  ) {
    for (;;) {
      signal?.throwIfAborted()
      const captured = capture()
      if (!captured) {
        this.byJournal.delete(journal)
        return null
      }
      const answer = this.currentWorkSql(journal, captured)
      if (answer) {
        return answer
      }
      const authority = copyJournalCurrentWorkAuthority(captured.authority)
      const asked = journalPosition(journal)
      const result = await this.pendingWork.read(
        journal,
        JSON.stringify([asked.cursor, asked.physicalCursor, captured.contextId, authority]),
        (readSignal) =>
          journal.reads.work({ authority, operation: { kind: 'state' } }, { signal: readSignal }),
        signal
      )
      if (!result) {
        continue
      }
      signal?.throwIfAborted()
      const recaptured = capture()
      if (!recaptured) {
        this.byJournal.delete(journal)
        return null
      }
      if (
        recaptured.contextId !== captured.contextId ||
        !journalSqlWorkAnswerIsCurrent(journal, () => recaptured.authority, authority, result)
      ) {
        assertJournalPositionReachable(journal, asked, result)
        continue
      }
      this.remember(journal, recaptured, result, captured.contextId)
      return result
    }
  }

  /** One attempt: the caller's rows and work from one reader snapshot, validated against live
   *  authority; a cached answer is reused only at that same snapshot. Null when authority changed
   *  during the read; the change's own publication schedules the replacement. */
  async captureWorkFrame<T>(
    journal: SqlAgentSessionJournal,
    capture: () => CapturedWork | null,
    read: (work: JournalDomainHistoryWork | undefined) => Promise<{
      value: T
      work?: JournalSqlWorkResult
    }>
  ): Promise<{ answer: JournalSqlWorkResult | null; value: T; current: () => boolean } | null> {
    const captured = capture()
    if (!captured) {
      this.byJournal.delete(journal)
      return { answer: null, value: (await read(undefined)).value, current: () => !capture() }
    }
    const cached = this.currentWorkSql(journal, captured)
    const frame = await readJournalSqlWorkFrame(
      journal,
      () => {
        const live = capture()
        return live && live.contextId === captured.contextId ? live.authority : null
      },
      read,
      cached
    )
    if (frame && frame.answer !== cached) {
      this.remember(journal, captured, frame.answer, captured.contextId)
    }
    return frame
  }

  private remember(
    journal: SqlAgentSessionJournal,
    captured: CapturedWork,
    answer: JournalSqlWorkResult,
    contextId: string | null
  ) {
    if (this.currentEntry(journal)?.kind !== 'full' || !this.currentWorkSql(journal, captured)) {
      this.byJournal.set(journal, { kind: 'work-only', answer, contextId })
    }
  }

  /** Discard an invalidated asynchronous answer before touching the existing publication cache. */
  async readSql(
    journal: SqlAgentSessionJournal,
    capture: () => CapturedWork | null,
    invalidated: () => void,
    observed?: (projection: StructuredAgentSessionJournalProjection) => void,
    turnEnd?: StructuredAgentSessionTurnEndPolicy
  ): Promise<StructuredAgentSessionJournalProjection | null> {
    for (;;) {
      const captured = capture()
      if (!captured) {
        if (!journal.isClosed) {
          invalidated()
        }
        return null
      }
      const currentProjection = this.currentSql(journal, captured, turnEnd)
      if (currentProjection) {
        observed?.(currentProjection)
        return currentProjection
      }
      const contextId = captured.contextId
      const authority = copyJournalWorkAuthority(captured.authority)
      const asked = journalPosition(journal)
      const { cursor } = asked
      const priorEntry = this.byJournal.get(journal)
      const prior = priorEntry?.kind === 'full' ? priorEntry.projection : undefined
      const sameContext =
        prior?.epoch === cursor.epoch && prior.contextId === contextId ? prior : undefined
      const input = {
        authority,
        start: sameContext?.submissionCount ?? 0,
        floor: sameContext ? 0 : undefined,
        firstInputSubmissionKey: sameContext?.firstInputSubmissionKey ?? null,
        ...(turnEnd?.botSession ? { botSession: true as const } : {})
      }
      const key = JSON.stringify({ ...asked, contextId, input })
      const result = await this.pending.read(journal, key, () => journal.reads.observer(input))
      if (!result) {
        continue
      }
      const current = capture()
      if (
        !current ||
        journal.isClosed ||
        !sameJournalCursor(result.cursor, journal.cursor()) ||
        !sameJournalCursor(result.physicalCursor, journal.physicalCursor()) ||
        authority.handle !== journal.observationHandle() ||
        !sameJournalCursor(authority.openedThrough, journal.openingCursor()) ||
        current.contextId !== contextId ||
        !sameJournalWorkAuthority(current.authority, authority) ||
        !sameJournalWorkAuthority(result.authority, authority)
      ) {
        assertJournalPositionReachable(journal, asked, result)
        invalidated()
        return null
      }
      const projection: StructuredAgentSessionJournalProjection = {
        ...result.cursor,
        lastActivityAt: result.lastActivityAt,
        contextId,
        fence: authority.record?.currentFence,
        liveFence: result.work.liveFence,
        workRevision: authority.operationalRevision,
        stopRevision: authority.stopRevision,
        usageLimitCut: result.usageLimitCut,
        signedOutContinue: result.signedOutContinue ?? null,
        state: withHostTurnEnd(
          result.state,
          turnEnd?.quietEnd,
          result.usageLimitCut !== null,
          turnEnd?.askedOwner
        ),
        ...result.indicators,
        authority,
        work: result.work
      }
      const stop = authority.stop
      const savedStop = stop && { sequence: stop.sequence, event: stop.event }
      this.byJournal.set(journal, {
        kind: 'full',
        projection,
        rawState: result.state,
        botSession: turnEnd?.botSession === true,
        physicalCursor: result.physicalCursor,
        savedStop
      })
      observed?.(projection)
      return projection
    }
  }
}
