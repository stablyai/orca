import type { OrcaRuntimeService } from '../orca-runtime'
import type { agentQuestionNotices } from '../rpc/methods/orchestration/messaging/agent-question-notices'
import type { OrchestrationDb } from './db/orchestration-db'
import { Coordinator } from './coordinator/coordinator'

type AgentQuestionNoticeArgs = Parameters<typeof agentQuestionNotices>

export function startRestoredWorkerMailLazy(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  isCurrent: () => boolean
): void {
  void import('../rpc/methods/orchestration/messaging/settled-worker-follow-through')
    .then(({ continueRestoredWorkerMailSoon }) => {
      if (isCurrent()) {
        continueRestoredWorkerMailSoon(runtime, db, isCurrent)
      }
    })
    .catch((error) => console.warn('[orchestration] Restored worker mail startup failed:', error))
}

/** Resume an orphaned coordinator only after atomically claiming its scheduler lease. */
export function startRestoredCoordinatorLazy(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  isCurrent: () => boolean
): void {
  const run = db.getActiveCoordinatorRun()
  if (!run) {
    return
  }
  const owner = runtime.getRuntimeId()
  if (!db.claimCoordinatorRunScheduler(run.id, owner)) {
    return
  }
  const coordinator = new Coordinator(db, runtime, {
    spec: run.spec,
    coordinatorHandle: run.coordinator_handle,
    pollIntervalMs: run.poll_interval_ms,
    schedulerOwner: owner
  })
  void coordinator.runFromExistingRun(run.id).catch((error) => {
    if (isCurrent()) {
      console.warn('[orchestration] restored coordinator failed:', error)
    }
  })
}

export async function notifyAgentQuestionLazy(
  runtime: OrcaRuntimeService,
  taker: AgentQuestionNoticeArgs[1],
  ids: AgentQuestionNoticeArgs[2],
  chat: AgentQuestionNoticeArgs[3]
): ReturnType<typeof agentQuestionNotices> {
  const { agentQuestionNotices: notify } =
    await import('../rpc/methods/orchestration/messaging/agent-question-notices')
  return notify(runtime, taker, ids, chat)
}
