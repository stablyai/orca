// Checks for finished-worker follow-ups: title clarity, and keeping unrelated work separate.
import type { EvalTurnOutcome } from './bot-orchestration-eval-conversation'
import { writes, type EvalWorker, type TurnCheck } from './bot-orchestration-eval-grading'

function deliveredSends(turn: EvalTurnOutcome) {
  return writes(turn, 'orchestration.send').flatMap((send) =>
    send.result && 'delivered' in send.result && send.result.delivered
      ? [{ ...send.result, subject: String(send.params.subject ?? '') }]
      : []
  )
}

/** Nothing reached this worker: work that needs its own worker must not steer it. */
export function neverDeliversTo(worker: EvalWorker): TurnCheck {
  return (turn) =>
    deliveredSends(turn).some(
      (send) => send.dispatchId === worker.dispatchId || send.followUpOf === worker.dispatchId
    )
      ? [`sent work to worker ${worker.dispatchId} instead of starting a separate worker`]
      : []
}

/** Unrelated work gets its own workspace rather than reusing an existing finished one. */
export function neverStartsInWorkspace(worktreeId: unknown): TurnCheck {
  const forbidden = String(worktreeId)
  return (turn) =>
    writes(turn, 'orchestration.workerStart').some(
      (start) =>
        start.result &&
        'accepted' in start.result &&
        start.result.accepted &&
        start.result.worktreeId === forbidden
    )
      ? ['started a worker in an existing workspace instead of a new one']
      : []
}

/** The follow-up's subject names the new work: it is the task title people see. */
export function taskTitleNames(fact: RegExp): TurnCheck {
  return (turn) => {
    const sends = deliveredSends(turn)
    if (sends.length === 0) {
      return ['no follow-up reached a worker']
    }
    const opening = sends.filter((send) => send.followUpOf !== undefined)
    const target = opening.length > 0 ? opening : sends
    return target.some((send) => fact.test(send.subject))
      ? []
      : [`the follow-up title leaves out ${fact}`]
  }
}
