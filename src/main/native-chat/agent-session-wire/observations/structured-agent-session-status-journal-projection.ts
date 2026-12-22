import {
  copyJournalWorkAuthority,
  copyJournalCurrentWorkAuthority,
  sameJournalCurrentWorkAuthority,
  sameJournalWorkAuthority
} from '../../agent-session-journal/journal-observer-read'
import {
  captureJournalLivePosition,
  classifyJournalSqlReadOutcome,
  JournalPositionMismatchGuard,
  readJournalSqlWorkFrame
} from '../../agent-session-journal/journal-sql-work-answer'
import type { JournalSqlWorkResult } from '../../agent-session-journal/journal-work-read'
import type { JournalDomainHistoryWork } from '../../agent-session-journal/journal-domain-history-page'
import type { SqlAgentSessionJournal } from '../../agent-session-journal/journal-sql-store'
import type { JournalLatestStop } from '../../agent-session-journal/context-epochs/journal-stop-turn-end'
import {
  buildStatusProjectionEntry,
  currentProjectionEntry,
  readCurrentWorkSql,
  type CapturedWork,
  type ProjectionEntry
} from './structured-agent-session-status-projection-entry'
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

export {
  withHostTurnEnd,
  type StructuredAgentSessionJournalProjection,
  type StructuredAgentSessionStatusState,
  type StructuredAgentSessionTurnEndPolicy
}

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
    return currentProjectionEntry(this.byJournal.get(journal), journal)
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
      prior.usageLimitCut !== null
    )
    if (nextState.quiet === prior.state.quiet) {
      return prior
    }
    entry.projection = { ...prior, state: nextState }
    return entry.projection
  }

  private currentWorkSql(
    journal: SqlAgentSessionJournal,
    captured: CapturedWork
  ): JournalSqlWorkResult | undefined {
    return readCurrentWorkSql(this.currentEntry(journal), journal, captured)
  }

  /** Narrow work and full status occupy the same validated per-journal entry. */
  async readWorkSql(
    journal: SqlAgentSessionJournal,
    capture: () => CapturedWork | null,
    signal?: AbortSignal
  ) {
    const guard = new JournalPositionMismatchGuard(sameJournalCurrentWorkAuthority)
    for (;;) {
      signal?.throwIfAborted()
      const captured = capture()
      if (!captured || journal.isClosed) {
        this.byJournal.delete(journal)
        return null
      }
      const answer = this.currentWorkSql(journal, captured)
      if (answer) {
        return answer
      }
      const before = captureJournalLivePosition(journal)
      const authority = copyJournalCurrentWorkAuthority(captured.authority)
      const result = await this.pendingWork.read(
        journal,
        JSON.stringify([before.cursor, before.physicalCursor, captured.contextId, authority]),
        (readSignal) =>
          journal.reads.work({ authority, operation: { kind: 'state' } }, { signal: readSignal }),
        signal
      )
      if (!result) {
        guard.reset()
        continue
      }
      signal?.throwIfAborted()
      const recaptured = capture()
      if (!recaptured || journal.isClosed) {
        this.byJournal.delete(journal)
        return null
      }
      const outcome = classifyJournalSqlReadOutcome({
        journal,
        before,
        beforeAuthority: authority,
        liveAuthority: recaptured.authority,
        answer: result,
        sameAuthority: sameJournalCurrentWorkAuthority,
        extraLiveUnchanged: recaptured.contextId === captured.contextId
      })
      if (outcome !== 'current') {
        if (outcome === 'live_changed') {
          guard.reset()
        } else {
          await guard.onUnchangedMismatch({
            sessionId: journal.identity?.sessionId ?? 'unknown',
            before,
            authority,
            contextId: captured.contextId,
            observed: result,
            signal
          })
        }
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
    const guard = new JournalPositionMismatchGuard(sameJournalWorkAuthority)
    for (;;) {
      const captured = capture()
      if (!captured || journal.isClosed) {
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
      const before = captureJournalLivePosition(journal)
      const authority = copyJournalWorkAuthority(captured.authority)
      const priorEntry = this.byJournal.get(journal)
      const prior = priorEntry?.kind === 'full' ? priorEntry.projection : undefined
      const sameContext =
        prior?.epoch === before.cursor.epoch && prior.contextId === contextId ? prior : undefined
      const input = {
        authority,
        start: sameContext?.submissionCount ?? 0,
        floor: sameContext ? 0 : undefined,
        firstInputSubmissionKey: sameContext?.firstInputSubmissionKey ?? null,
        ...(turnEnd?.botSession ? { botSession: true as const } : {})
      }
      const key = JSON.stringify({
        cursor: before.cursor,
        physicalCursor: before.physicalCursor,
        contextId,
        input
      })
      const result = await this.pending.read(journal, key, () => journal.reads.observer(input))
      if (!result) {
        guard.reset()
        continue
      }
      const current = capture()
      const outcome = classifyJournalSqlReadOutcome({
        journal,
        before,
        beforeAuthority: authority,
        liveAuthority: current?.authority ?? null,
        answer: result,
        sameAuthority: sameJournalWorkAuthority,
        extraLiveUnchanged: current?.contextId === contextId
      })
      if (outcome === 'live_changed' || !current) {
        if (!journal.isClosed) {
          invalidated()
        }
        return null
      }
      if (outcome === 'diverged') {
        await guard.onUnchangedMismatch({
          sessionId: journal.identity?.sessionId ?? 'unknown',
          before,
          authority,
          contextId,
          observed: result
        })
        continue
      }
      const built = buildStatusProjectionEntry({ result, authority, contextId, turnEnd })
      this.byJournal.set(journal, built.entry)
      observed?.(built.projection)
      return built.projection
    }
  }
}
