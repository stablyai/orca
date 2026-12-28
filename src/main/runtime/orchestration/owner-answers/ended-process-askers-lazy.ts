import type { OrcaRuntimeService } from '../../orca-runtime'
import type { OrchestrationDb } from '../db/orchestration-db'
import { readUnreadAnswerAskers } from '../db/owner-messages/owner-answer-withdrawal'
import { AGENT_PROCESS_MARK_PREFIX } from '../terminal-authority/asking-agent-confirmation'

/** After a terminal's command finished or the terminals were listed; free unless a hand-typed agent's
 *  answer is unread. */
export function takeBackAnswersOfEndedProcessAskersLazy(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb | null
): void {
  try {
    if (
      !db ||
      !readUnreadAnswerAskers(db).some((asker) =>
        asker.asker_launch_hash?.startsWith(AGENT_PROCESS_MARK_PREFIX)
      )
    ) {
      return
    }
  } catch (error) {
    console.warn('[orchestration] failed to read unread answers', error)
    return
  }
  void import('../../rpc/methods/owner-messages/ended-process-askers')
    .then(({ takeBackAnswersOfEndedProcessAskers }) =>
      takeBackAnswersOfEndedProcessAskers(runtime, db)
    )
    .catch((error) => console.warn('[orchestration] failed to recheck asking agents', error))
}
