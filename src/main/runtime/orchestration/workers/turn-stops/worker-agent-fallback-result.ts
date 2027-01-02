// Telling a worker's creator how its move to a fallback agent went, also after a restart.
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { DispatchContextRow } from '../../db/orchestration-records'
import { readWorkerPresence } from '../../db/worker-presence/worker-presence-store'
import type {
  WorkerFallbackOutcome,
  WorkerFallbackResult
} from '../../db/worker-presence/worker-fallback-result-store'
import { dispatchReportMailbox } from '../reports/dispatch-report-mailbox'
import { escalateWorkerFailure } from '../reports/worker-failure-escalation'
import { readRecordedFallback } from './recorded-worker-fallback'
import { stopReportId } from './worker-turn-stop-report'

const TRIGGER_WORDS = {
  'usage-limit': 'hit a usage, quota or rate limit',
  'sign-in': 'is waiting on a sign-in',
  'start-failed': 'could not start',
  crashed: 'ended in the middle of a turn',
  hung: 'made no progress, with no tool running, for 10 minutes',
  'provider-unavailable': 'found its provider busy or unreachable'
} as const

const STOPPED_FOR_GOOD =
  'Someone stopped this worker during the move, so do not start the task again unless the user asks.'

/** Start states that show no agent working on the Task yet. */
const UNCONFIRMED_STARTS: readonly string[] = ['starting', 'start_unknown']

type Notify = (handle: string, type: string) => void

/** Mails the move's result and settles everything owed about that stop in one commit, so a restart
 *  sends it once or not at all. True once the mail exists. */
export function writeWorkerFallbackResult(
  db: OrchestrationDb,
  dispatch: DispatchContextRow,
  result: WorkerFallbackResult & { outcome: WorkerFallbackOutcome },
  notify: Notify
): boolean {
  const { key, describe, payload, notice } = resultMail(dispatch, result, result.outcome)
  const id = stopReportId(dispatch.id, key)
  const woken: Parameters<Notify>[] = []
  const sent = db.fallbackResults.settleWith(dispatch.id, () => {
    escalateWorkerFailure(
      db,
      dispatch,
      {
        id,
        from: result.from,
        mailbox: () => dispatchReportMailbox(db, dispatch),
        describe,
        payload: {
          taskId: dispatch.task_id,
          dispatchId: dispatch.id,
          handle: result.from,
          agentFallback: { fromAgent: result.fromAgent, trigger: result.trigger, ...payload }
        },
        ...(notice ? { notice } : {})
      },
      (...mail) => woken.push(mail)
    )
    return db.inbox.getMessageById(id) !== undefined
  })
  woken.forEach((mail) => notify(...mail))
  return sent
}

function resultMail(
  dispatch: DispatchContextRow,
  result: WorkerFallbackResult,
  outcome: WorkerFallbackOutcome
): {
  key: string
  describe: (task: string) => { subject: string; body: string }
  payload: Record<string, unknown>
  notice?: true
} {
  const worker = `Worker ${result.from} on ${result.fromAgent ?? 'its agent'} ${TRIGGER_WORDS[result.trigger]}`
  const notMoved = 'Worker could not move to a fallback agent'
  switch (outcome.kind) {
    case 'moved': {
      const { agent, dispatchId, refusals } = outcome
      const skipped = refusals.length
        ? ` Agents before it could not start (${refusals.join('; ')}).`
        : ''
      return {
        key: 'agent-fallback',
        describe: (task) => ({
          subject: `Worker moved to fallback agent ${agent}`,
          body: `${worker}, so Orca ${result.ended ? '' : 'stopped it and '}started task ${task} on ${agent}${dispatchId ? ` as Dispatch ${dispatchId}` : ''}, in the same workspace.${skipped} Its report comes from that worker.`
        }),
        payload: { agent, ...(dispatchId ? { dispatchId } : {}) },
        notice: true
      }
    }
    case 'helpers':
      return {
        key: 'agent-fallback-helpers',
        describe: (task) => ({
          subject: notMoved,
          body: `${worker} on task ${task}. ${result.cancelled ? 'It was then stopped for good' : 'Orca stopped it'}, but Orca could not confirm its helpers stopped (${outcome.running.join('; ')}), so it started no fallback agent while they may still work in its workspace. Stop them with worker-stop --dispatch <helper>, or close the terminal of an abandoned one${result.cancelled ? `. ${STOPPED_FOR_GOOD}` : `, then start it again with worker-start --task ${dispatch.task_id} --retry-of ${dispatch.id} --agent <agent>, or tell the user.`}`
        }),
        payload: { helpersRunning: outcome.running }
      }
    case 'cut':
      return {
        key: 'agent-fallback-failed',
        describe: (task) => ({
          subject: notMoved,
          body: `${worker} on task ${task}. Orca restarted while it was moving the task to a fallback agent, and none is known to have started. Check with worker-show --dispatch ${dispatch.id} that it and its helpers stopped, then start it again with worker-start --task ${dispatch.task_id} --retry-of ${dispatch.id} --agent <agent>, or tell the user.`
        }),
        payload: { refusals: [] }
      }
    case 'failed': {
      const { refusals, attempt } = outcome
      return {
        key: 'agent-fallback-failed',
        describe: (task) => ({
          subject: notMoved,
          body: `${worker} on task ${task}. ${result.ended ? 'It had ended, and Orca tried' : 'Orca stopped it'} to start the task on its fallback agents, and none is confirmed to be working on it (${refusals.join('; ')}). ${recoveryAdvice(dispatch, attempt, result.cancelled)}`
        }),
        payload: { refusals, ...(attempt ? { attemptedDispatchId: attempt.id } : {}) }
      }
    }
  }
}

function recoveryAdvice(
  dispatch: DispatchContextRow,
  attempt: Extract<WorkerFallbackOutcome, { kind: 'failed' }>['attempt'],
  cancelled?: true
): string {
  if (cancelled) {
    return attempt && !attempt.failed
      ? `Its start as Dispatch ${attempt.id} may still be running: stop it with worker-stop --dispatch ${attempt.id}. ${STOPPED_FOR_GOOD}`
      : STOPPED_FOR_GOOD
  }
  const retry = (of: string) =>
    `Start it again with worker-start --task ${dispatch.task_id} --retry-of ${of} --agent <agent>, or tell the user.`
  if (!attempt) {
    return retry(dispatch.id)
  }
  // A retry of a circuit-broken Dispatch is refused.
  if (attempt.circuitBroken) {
    return `Its start as Dispatch ${attempt.id} tripped the circuit breaker, so a retry of it is refused: tell the user.`
  }
  if (attempt.failed) {
    return retry(attempt.id)
  }
  return `Its start as Dispatch ${attempt.id} may still be running: check worker-show --dispatch ${attempt.id} before acting, and retry with --retry-of ${attempt.id} only once it shows failed, or tell the user.`
}

/** What an earlier run's move still owes its creator; null when nothing, or when this start's pass over
 *  stopped workers reports or moves the worker itself. */
export function fallbackOutcomeAfterRestart(
  db: OrchestrationDb,
  dispatch: DispatchContextRow,
  result: WorkerFallbackResult
): WorkerFallbackOutcome | null {
  if (result.outcome) {
    return result.outcome
  }
  const started = startedInItsPlace(db, dispatch.id)
  if (started) {
    const { id, status, state, agent } = started
    const circuitBroken = status === 'circuit_broken'
    const failed = status === 'failed' || circuitBroken
    // The retry is recorded before its terminal opens, so it alone proves no start.
    return failed || UNCONFIRMED_STARTS.includes(state)
      ? {
          kind: 'failed',
          refusals: [`${agent}: its start was cut by a restart of Orca, or failed`],
          attempt: { id, failed, ...(circuitBroken ? { circuitBroken } : {}) }
        }
      : { kind: 'moved', agent, dispatchId: id, refusals: [] }
  }
  // Someone stopped the worker for good, or already started its Task again.
  if (result.cancelled || db.dispatches.getDispatchContext(dispatch.task_id)?.id !== dispatch.id) {
    return null
  }
  const presence = readWorkerPresence(db, dispatch.id)
  const stillReported = result.ended
    ? presence?.presence === 'gone' && presence.report !== null
    : (dispatch.status === 'pending' || dispatch.status === 'dispatched') &&
      !db.workerStops.isWorkerStopRequested(dispatch.id)
  return stillReported ? null : { kind: 'cut' }
}

/** The Dispatch a move, not a person, started in this one's place. */
function startedInItsPlace(
  db: OrchestrationDb,
  dispatchId: string
): { id: string; status: string; state: string; agent: string } | undefined {
  for (const { id, status, state, startOptions } of db.fallbackResults.listRetries(dispatchId)) {
    const move = readRecordedFallback(startOptions)?.agentFallback
    if (move?.fromDispatchId === dispatchId) {
      return { id, status, state, agent: move.ran.at(-1) ?? 'its fallback agent' }
    }
  }
  return undefined
}
