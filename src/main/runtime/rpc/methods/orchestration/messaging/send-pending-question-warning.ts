import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { localOrchestrationCliCommand } from '../../../../orchestration/workers/launch/orchestration-cli-command'
import type { SendRecipientWarning } from './send-recipient-warning'

export function pendingQuestionWarnings(
  db: OrchestrationDb,
  dispatchId: string | undefined
): SendRecipientWarning[] {
  const questionId = dispatchId && db.getPendingQuestionId(dispatchId)
  return questionId
    ? [
        {
          code: 'pending_question',
          recipient: `dispatch:${dispatchId}`,
          pendingQuestionId: questionId,
          message: `Dispatch ${dispatchId} has an unanswered question ${questionId}, and this message does not answer it. To answer it, run \`${localOrchestrationCliCommand()} orchestration reply --id ${questionId} --body '...'\`.`
        }
      ]
    : []
}
