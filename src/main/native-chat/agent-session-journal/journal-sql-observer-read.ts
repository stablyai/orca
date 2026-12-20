import { readJournalDomainWaitingMessageIds } from './journal-domain-queue-reads'
import { readJournalDomainSubmissionAttempt } from './journal-domain-submission-records'
import { readJournalSqlCurrentWork, readJournalSqlWorkState } from './journal-sql-work-read'
import { withStructuredAgentSessionDiedTurnVerdict } from '../agent-session-wire/observations/structured-agent-session-work-policy'
import type { JournalSqlStatusContext } from './journal-sql-status-context'
import type { JournalObserverRead, JournalObserverResult } from './journal-observer-read'
import { readJournalSqlStatusState } from './journal-sql-status-state'
import { readJournalSqlStatusIndicators } from './journal-sql-status-indicators'
import { latestRequestBoundary, usageLimitCutForBoundary } from './journal-sql-status-cuts'
import { readJournalSqlSignedOutContinue } from './journal-sql-signed-out-continue'
import { readJournalSqlGoalRows } from './journal-sql-item-reads'
import { agentSessionThreadGoalStartsTurns } from '../../../shared/agent-session/thread-goals/agent-session-thread-goal'

/** Status, cuts and current work share one ready snapshot and one captured live authority. */
export function readJournalSqlObserver(
  context: JournalSqlStatusContext,
  input: JournalObserverRead
): JournalObserverResult {
  const { authority } = input
  const work = readJournalSqlCurrentWork(context, authority)
  const state: JournalObserverResult['state'] = withStructuredAgentSessionDiedTurnVerdict(
    readJournalSqlStatusState(
      context,
      authority.record?.currentFence,
      work.scope,
      input.botSession === true
    ),
    work.diedTurn()
  )
  // Keep the draft ID for both handed-off messages and those still waiting behind them.
  const request = state.latestRequest
  if (
    state.owesWork &&
    !work.activeTurn() &&
    state.summary.status === 'working' &&
    request?.kind === 'turn' &&
    request.outcome === 'success'
  ) {
    state.owedMessageIds = context
      .statusInputs()
      .filter(work.scope.owesSend)
      .flatMap(({ queuedMessageId, clientMessageId }) => {
        if (queuedMessageId !== `queue-batch:${clientMessageId}`) {
          return queuedMessageId ?? clientMessageId
        }
        const { scope } = context
        const batch = readJournalDomainSubmissionAttempt(scope.db, scope, clientMessageId, false)
        return [queuedMessageId, ...(batch?.admission.batchMessageIds ?? [])]
      })
      .concat(readJournalDomainWaitingMessageIds(context.scope.db, context.scope))
  }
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
    work: readJournalSqlWorkState(context, work, input.authority)
  }
}
