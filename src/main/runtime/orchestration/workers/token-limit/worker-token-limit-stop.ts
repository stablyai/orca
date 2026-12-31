import {
  spendWorkerTokenLimit,
  workerTokenLimit,
  type WorkerTokenLimit
} from '#shared/orchestration/workers/worker-token-limit'
import type { WorkerStopReceipt } from '#shared/orchestration/workers/orchestration-worker-stop-receipt'
import type { AgentTokenSpend } from '#shared/agent-session/agent-token-spend'
import { errorMessage } from '#shared/errors/error-message'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { DispatchContextRow } from '../../db/orchestration-records'
import { workerStartOptions } from '../launch/worker-launch-observation'
import { dispatchReportMailbox } from '../reports/dispatch-report-mailbox'
import { escalateWorkerFailure } from '../reports/worker-failure-escalation'
import { chatWorkerDispatches } from '../turn-stops/chat-worker-error-escalation'
import type { WorkerTurnStopReportDeps } from '../turn-stops/worker-turn-stop-report'

export type StopLimitedWorker = (
  dispatchId: string
) => Promise<
  Pick<WorkerStopReceipt, 'state' | 'alreadySettled' | 'lastError' | 'helpers' | 'helperStopError'>
>

type TokenLimitDeps = {
  db: OrchestrationDb | null
  stopWorker: StopLimitedWorker
  notify: WorkerTurnStopReportDeps['notify']
}

/** Adds what a chat just used to its limited worker, and stops that worker at its limit. */
export async function spendWorkerTokens(
  sessionId: string,
  spend: AgentTokenSpend,
  deps: TokenLimitDeps
): Promise<void> {
  const { db } = deps
  if (!db) {
    return
  }
  try {
    await Promise.all(
      chatWorkerDispatches(sessionId, db).map(async ({ dispatch, from }) => {
        const limit = recordSpend(db, dispatch.id, spend)
        // A start still settling cannot be stopped; stopStartedWorkerAtLimit does it afterwards.
        if (
          limit?.reached &&
          db.workerDispatches.getWorkerDispatch(dispatch.id)?.state !== 'starting'
        ) {
          await stopAtLimit(db, dispatch, from, limit, deps)
        }
      })
    )
  } catch (error) {
    console.warn('[orchestration] enforcing a worker token limit failed', sessionId, error)
  }
}

/** Stops a worker that reached its limit while its start was still settling. */
export async function stopStartedWorkerAtLimit(
  dispatchId: string,
  deps: TokenLimitDeps & { db: OrchestrationDb }
): Promise<void> {
  const { db } = deps
  const worker = db.workerDispatches.getWorkerDispatch(dispatchId)
  const dispatch = db.dispatches.getDispatchContextById(dispatchId)
  const limit = worker && workerTokenLimit(workerStartOptions(worker.start_options))
  const from = worker?.agent_terminal_handle ?? dispatch?.assignee_handle
  if (
    dispatch &&
    from &&
    limit?.reached &&
    (worker?.state === 'ready' || worker?.state === 'start_unknown')
  ) {
    await stopAtLimit(db, dispatch, from, limit, deps)
  }
}

function recordSpend(
  db: OrchestrationDb,
  dispatchId: string,
  spend: AgentTokenSpend
): WorkerTokenLimit | undefined {
  const worker = db.workerDispatches.getWorkerDispatch(dispatchId)
  const options = worker && workerStartOptions(worker.start_options)
  const limit = workerTokenLimit(options)
  if (!limit) {
    return undefined
  }
  const next = spendWorkerTokenLimit(options?.tokenLimit, limit, spend)
  db.workerDispatches.mergeWorkerStartOptions(dispatchId, (json) =>
    JSON.stringify({ ...workerStartOptions(json), tokenLimit: next })
  )
  return next
}

async function stopAtLimit(
  db: OrchestrationDb,
  dispatch: DispatchContextRow,
  from: string,
  limit: WorkerTokenLimit,
  { stopWorker, notify }: TokenLimitDeps
): Promise<void> {
  let problem: string | undefined
  let helperProblem: string | undefined
  try {
    const receipt = await stopWorker(dispatch.id)
    // It reported or was stopped first: that outcome stands.
    if (receipt.alreadySettled) {
      return
    }
    if (receipt.state !== 'stopped') {
      problem = receipt.lastError ?? `its state is ${receipt.state}`
    }
    helperProblem = unconfirmedHelpers(receipt)
  } catch (error) {
    problem = errorMessage(error)
  }
  const spent = `${limit.used} of ${limit.max} tokens`
  const helperNote = helperProblem
    ? ` Orca could not confirm that its helpers stopped: ${helperProblem}`
    : ''
  const unconfirmedId = `token-limit:${dispatch.id}:unconfirmed`
  escalateWorkerFailure(
    db,
    dispatch,
    {
      id: problem ? unconfirmedId : `token-limit:${dispatch.id}:stopped`,
      // The coordinator already has the escalation; this only updates it.
      ...(!problem && db.inbox.getMessageById(unconfirmedId) ? { notice: true as const } : {}),
      from,
      mailbox: () => dispatchReportMailbox(db, dispatch),
      describe: (task) =>
        problem
          ? {
              subject: 'Worker passed its token limit but may still run',
              body: `The worker on ${task} used ${spent}. Orca could not confirm that it stopped: ${problem}${helperNote}`
            }
          : {
              subject: helperProblem
                ? 'Worker stopped at its token limit, but its helpers may still run'
                : 'Worker stopped at its token limit',
              body: `The worker on ${task} used ${spent}, so Orca stopped it. Its workspace keeps the work so far. Orca does not retry it; read its output with worker-read --dispatch ${dispatch.id} before you start the Task again.${helperNote}`
            },
      payload: {
        taskId: dispatch.task_id,
        dispatchId: dispatch.id,
        handle: from,
        stopReason: 'token_limit',
        maxTokens: limit.max,
        usedTokens: limit.used
      }
    },
    notify
  )
}

function unconfirmedHelpers({
  helpers,
  helperStopError
}: Awaited<ReturnType<StopLimitedWorker>>): string | undefined {
  const unconfirmed = (helpers ?? [])
    .filter((helper) => helper.outcome === 'unconfirmed')
    .map(({ dispatchId, lastError }) => (lastError ? `${dispatchId} (${lastError})` : dispatchId))
  return [...unconfirmed, ...(helperStopError ? [helperStopError] : [])].join(', ') || undefined
}
