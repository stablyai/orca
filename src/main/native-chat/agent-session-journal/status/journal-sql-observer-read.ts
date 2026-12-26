import {
  readJournalSqlCurrentWork,
  readJournalSqlWorkState
} from '../current-work/journal-sql-work-read'
import { withStructuredAgentSessionDiedTurnVerdict } from '../../agent-session-wire/observations/structured-agent-session-work-policy'
import type { JournalSqlStatusContext } from './journal-sql-status-context'
import type { JournalObserverRead, JournalObserverResult } from './journal-observer-read'
import { readJournalSqlStatusState } from './journal-sql-status-state'
import { readJournalSqlStatusIndicators } from './journal-sql-status-indicators'
import {
  isUnansweredRequestRow,
  latestRequestBoundary,
  usageLimitCutForBoundary,
  type LatestRequestBoundary
} from '../journal-sql-status-cuts'
import { readJournalSqlSignedOutContinue } from '../continuation/journal-sql-signed-out-continue'
import { readJournalSqlGoalRows } from '../history/journal-sql-item-reads'
import { agentSessionThreadGoalStartsTurns } from '../../../../shared/agent-session/thread-goals/agent-session-thread-goal'

/** Whether the newest request is a message nobody has answered yet. */
export const endsAtUnansweredRequest = (
  context: JournalSqlStatusContext,
  latest: LatestRequestBoundary
): boolean =>
  latest.kind === 'user'
    ? isUnansweredRequestRow(context, latest.candidate.item)
    : latest.kind === 'none' && latest.unanswered === true

/** Status, cuts and current work share one ready snapshot and one captured live authority. */
export function readJournalSqlObserver(
  context: JournalSqlStatusContext,
  input: JournalObserverRead
): JournalObserverResult {
  const { authority } = input
  const work = readJournalSqlCurrentWork(context, authority)
  const state = withStructuredAgentSessionDiedTurnVerdict(
    readJournalSqlStatusState(
      context,
      authority.record?.currentFence,
      work.scope,
      input.botSession === true
    ),
    work.diedTurn()
  )
  // A dead generation starts no next turn, so its active goal cannot hold completion.
  const goalContinues =
    work.liveFence !== null &&
    agentSessionThreadGoalStartsTurns(
      readJournalSqlGoalRows(context.scope.db, context.scope.prefix)[0]
    )
  const latest = latestRequestBoundary(context, 0)
  const usageLimitCut = usageLimitCutForBoundary(context, latest, 0)
  return {
    cursor: { epoch: context.epoch, sequence: context.sequence },
    physicalCursor: { epoch: context.scope.epoch, sequence: context.sequence },
    lastActivityAt: context.lastActivityAt,
    authority,
    state: goalContinues ? { ...state, goalContinues } : state,
    indicators: readJournalSqlStatusIndicators(
      context,
      {
        start: input.start,
        floor: input.floor ?? context.contextFloor(),
        stop: authority.stop
      },
      work.scope,
      input.firstInputSubmissionKey
    ),
    usageLimitCut,
    signedOutContinue: readJournalSqlSignedOutContinue(context, 0, latest, usageLimitCut),
    ...(input.includeLatestRequestTurnId
      ? { latestRequestTurnItemId: latest.kind === 'turn' ? latest.item.itemId : null }
      : {}),
    work: {
      ...readJournalSqlWorkState(
        context,
        work,
        input.authority,
        state.summary.openAsyncQuestion?.itemId ?? null
      ),
      ...(endsAtUnansweredRequest(context, latest) ? { unansweredRequest: true as const } : {}),
      ...(state.toolCommand ? { toolCommand: state.toolCommand } : {}),
      ...(state.planWrite ? { planWrite: state.planWrite } : {})
    }
  }
}
