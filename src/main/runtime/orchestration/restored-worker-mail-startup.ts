import type { OrcaRuntimeService } from '../orca-runtime'
import type { agentQuestionNotices } from '../rpc/methods/orchestration/messaging/agent-question-notices'
import type { OrchestrationDb } from './db/orchestration-db'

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
  // Command jobs and pool members left mid-step before this start are carried on.
  void import('./hosts/host-registry-startup')
    .then(({ reconcileHostRegistry }) => reconcileHostRegistry(runtime))
    .catch((error) => console.warn('[orchestration] Host registry startup failed:', error))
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
