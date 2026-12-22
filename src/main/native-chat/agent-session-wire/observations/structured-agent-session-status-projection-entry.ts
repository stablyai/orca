import type { AgentJournalCursor } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { JournalLatestStop } from '../../agent-session-journal/context-epochs/journal-stop-turn-end'
import {
  copyJournalCurrentWorkAuthority,
  type JournalObserverResult,
  type JournalWorkAuthority
} from '../../agent-session-journal/journal-observer-read'
import { journalSqlWorkAnswerIsCurrent } from '../../agent-session-journal/journal-sql-work-answer'
import type { SqlAgentSessionJournal } from '../../agent-session-journal/journal-sql-store'
import type { JournalSqlWorkResult } from '../../agent-session-journal/journal-work-read'
import { sameJournalCursor } from '../../agent-session-journal/replay/journal-cursor'
import {
  withHostTurnEnd,
  type StructuredAgentSessionJournalProjection,
  type StructuredAgentSessionStatusState,
  type StructuredAgentSessionTurnEndPolicy
} from './structured-agent-session-turn-end-policy'

export type ProjectionEntry =
  | {
      kind: 'full'
      projection: StructuredAgentSessionJournalProjection
      rawState: StructuredAgentSessionStatusState
      botSession: boolean
      physicalCursor: AgentJournalCursor
      savedStop: JournalLatestStop | null
    }
  | { kind: 'work-only'; answer: JournalSqlWorkResult; contextId: string | null }

export type CapturedWork = { authority: JournalWorkAuthority; contextId: string | null }

export function currentProjectionEntry(
  entry: ProjectionEntry | undefined,
  journal: SqlAgentSessionJournal
): ProjectionEntry | undefined {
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

export function readCurrentWorkSql(
  entry: ProjectionEntry | undefined,
  journal: SqlAgentSessionJournal,
  captured: CapturedWork
): JournalSqlWorkResult | undefined {
  const authority = copyJournalCurrentWorkAuthority(captured.authority)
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

export function buildStatusProjectionEntry(args: {
  result: JournalObserverResult
  authority: JournalWorkAuthority
  contextId: string | null
  turnEnd?: StructuredAgentSessionTurnEndPolicy
}): {
  projection: StructuredAgentSessionJournalProjection
  entry: Extract<ProjectionEntry, { kind: 'full' }>
} {
  const { result, authority, contextId, turnEnd } = args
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
    state: withHostTurnEnd(result.state, turnEnd?.quietEnd, result.usageLimitCut !== null),
    ...result.indicators,
    authority,
    work: result.work
  }
  const stop = authority.stop
  const savedStop = stop && { sequence: stop.sequence, event: stop.event }
  return {
    projection,
    entry: {
      kind: 'full',
      projection,
      rawState: result.state,
      botSession: turnEnd?.botSession === true,
      physicalCursor: result.physicalCursor,
      savedStop
    }
  }
}
