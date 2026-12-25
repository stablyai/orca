import { startSpan } from '../../../observability/tracer'
import type { SqlAgentSessionJournal } from '../../agent-session-journal/journal-sql-store'
import type { JournalDomainHistoryWork } from '../../agent-session-journal/journal-domain-history-page'
import type { JournalSqlWorkResult } from '../../agent-session-journal/journal-work-read'
import { StructuredAgentSessionObservedWork } from './structured-agent-session-observed-work'
import { captureStructuredAgentSessionWorkAuthority } from './structured-agent-session-work-authority'
import type { StructuredAgentSessionStatusFeedDeps } from './structured-agent-session-status-feed-deps'
import {
  StructuredAgentSessionJournalProjections,
  type StructuredAgentSessionJournalProjection
} from './structured-agent-session-status-journal-projection'
import { isBotGroupMemberSession } from '../../../../shared/bots/bot-group'
import { CorruptJournalReads } from './corrupt-journal-reads'

type Observed = (projection: StructuredAgentSessionJournalProjection) => void

/** Rows and current work from one reader snapshot, validated against live authority once; null
 *  when that authority changed during the read. */
export type StructuredAgentSessionWorkFrameReader = <T>(
  sessionId: string,
  journal: SqlAgentSessionJournal,
  rows: (work: JournalDomainHistoryWork | undefined) => Promise<{
    value: T
    work?: JournalSqlWorkResult
  }>
) => Promise<{
  work: StructuredAgentSessionObservedWork | null
  value: T
  /** Whether live authority, the owning handle and the adopted cursor still match the frame. */
  current: () => boolean
} | null>

/** The existing per-handle cache binds the reader to its real live owners and publication path. */
export function createStructuredAgentSessionStatusReader(
  deps: StructuredAgentSessionStatusFeedDeps,
  invalidated: (sessionId: string) => void
) {
  const projections = new StructuredAgentSessionJournalProjections()
  const corrupt = new CorruptJournalReads()

  function readSql(
    sessionId: string,
    journal: SqlAgentSessionJournal,
    refresh: () => void,
    observed?: Observed
  ) {
    return corrupt.read(journal, () => readSqlOnce(sessionId, journal, refresh, observed))
  }

  async function readSqlOnce(
    sessionId: string,
    journal: SqlAgentSessionJournal,
    refresh: () => void,
    observed?: Observed
  ) {
    const cursor = journal.cursor()
    const revision = journal.stopMarks.revision()
    const saved = projections.savedStop(
      journal,
      deps.getConversation(sessionId)?.providerContextBoundary?.operationId ?? null
    )
    const latest = saved ? saved.value : await journal.stopMarks.latest()
    const record = deps.getConversation(sessionId)
    const workspaceId =
      record?.location.workspaceId ?? deps.sessions.get(sessionId)?.params.location.workspaceId
    const botSession =
      isBotGroupMemberSession(sessionId) ||
      (workspaceId !== undefined && deps.isBotHome?.(workspaceId) === true)
    const turnEnd =
      botSession || workspaceId !== undefined || deps.quietTurnEnd !== undefined
        ? {
            botSession,
            quietEnd: (outcome: 'success' | 'failure', usageLimited?: boolean) =>
              deps.quietTurnEnd?.(sessionId, outcome, usageLimited) === true
          }
        : undefined
    return projections.readSql(
      journal,
      () =>
        captureStructuredAgentSessionWorkAuthority(journal, sessionId, deps, {
          cursor,
          revision,
          latest: journal.stopMarks.withCurrentSettlement(latest)
        }),
      refresh,
      observed,
      turnEnd
    )
  }

  async function read(
    sessionId: string,
    journal?: SqlAgentSessionJournal,
    observed?: Observed,
    refresh = () => invalidated(sessionId)
  ): Promise<StructuredAgentSessionJournalProjection | null> {
    const source = journal ?? deps.sessions.get(sessionId)?.journal
    return source ? readSql(sessionId, source, refresh, observed) : null
  }

  const usageLimitCut = async (id: string, sweep = false) => {
    const journal = deps.sessions.get(id)?.journal
    if (!journal) {
      return null
    }
    const projection = await read(id, journal)
    if (projection || !sweep) {
      return (sweep ? projection?.signedOutContinue : null) ?? projection?.usageLimitCut ?? null
    }
    // A revision can invalidate the status projection while the same failed turn still needs a verdict.
    const current = () => !journal.isClosed && deps.sessions.get(id)?.journal === journal
    const cut = current() ? await journal.reads.usageLimitSweepCut() : null
    if (cut && current()) {
      startSpan('agentSession.limit-cut-recovered', { attributes: { sessionId: id } }).end()
      return cut
    }
    return null
  }

  const capture = (sessionId: string, journal: SqlAgentSessionJournal) => () =>
    captureStructuredAgentSessionWorkAuthority(journal, sessionId, deps, {
      cursor: journal.cursor(),
      revision: journal.stopMarks.revision(),
      latest: null
    })

  const observedWork = (journal: SqlAgentSessionJournal, answer: JournalSqlWorkResult | null) => {
    if (!answer) {
      return null
    }
    if (answer.result.kind !== 'state') {
      throw new Error('journal work reader returned another answer')
    }
    return new StructuredAgentSessionObservedWork(
      journal,
      answer.result.state,
      answer.cursor,
      answer
    )
  }

  const work = async (sessionId: string, journal: SqlAgentSessionJournal, signal?: AbortSignal) =>
    observedWork(
      journal,
      await projections.readWorkSql(journal, capture(sessionId, journal), signal)
    )

  const workFrame: StructuredAgentSessionWorkFrameReader = async (sessionId, journal, rows) => {
    const replaced = () => {
      const owner = deps.sessions.get(sessionId)?.journal
      return owner !== undefined && owner !== journal
    }
    if (replaced()) {
      return null
    }
    const frame = await projections.captureWorkFrame(journal, capture(sessionId, journal), rows)
    return frame && !replaced()
      ? {
          work: observedWork(journal, frame.answer),
          value: frame.value,
          current: () => frame.current() && !replaced()
        }
      : null
  }

  return Object.assign(read, { work, workFrame, usageLimitCut })
}
