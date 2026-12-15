import type { QuestionEntry } from '../../../../../shared/owner-inbox/owner-inbox-entry'
import { OrchestrationError } from '../../orchestration-error'

/** The refusal for an owner who read an earlier wording of a question that is still open. */
export function questionChanged(entry: QuestionEntry): OrchestrationError {
  return new OrchestrationError(
    'question_changed',
    `Question ${entry.id} changed while you were answering it. Read it again, then answer.`,
    { effectsApplied: false, questionId: entry.id, revision: entry.revision }
  )
}
