import type { OrchestrationSessionWorker } from '#shared/orchestration-session-workers'

/** What the status mark of a worker's row draws, and nothing else of this computer: no title, text,
 *  command or path. `address` is the random id its messages in the chat carry, which finds their row.
 *  The other fields an app expects stay, empty. */
export function sessionWorkerStatusOnly(
  worker: OrchestrationSessionWorker
): OrchestrationSessionWorker {
  const { dispatchId, agent, state, phase, activity, backgroundWait, pendingQuestion } = worker
  const { liveness, host, address, startedAt, settledAt } = worker
  return {
    dispatchId,
    agent,
    state,
    ...(phase ? { phase } : {}),
    activity,
    ...(backgroundWait ? { backgroundWait: { since: backgroundWait.since, commands: [] } } : {}),
    pendingQuestion,
    liveness,
    host,
    address,
    startedAt,
    settledAt,
    taskId: '',
    runId: '',
    title: '',
    worktreeId: null,
    paneKey: null,
    chatSessionId: null
  }
}
