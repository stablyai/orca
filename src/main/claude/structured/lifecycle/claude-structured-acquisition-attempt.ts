import type { ClaudeAcquisitionAttempt } from '../claude-structured-session-state'
import type { ClaudePromptRegistry } from '../permissions/claude-prompt-registry'
import { ClaudeJournalBoundDelivery } from '../journal/claude-journal-bound-delivery'

export function createClaudeAcquisitionAttempt(
  prompts: ClaudePromptRegistry
): ClaudeAcquisitionAttempt {
  let finish = (): void => {}
  const finished = new Promise<void>((resolve) => {
    finish = resolve
  })
  const attempt: ClaudeAcquisitionAttempt = {
    connection: null,
    prompts,
    delivery: new ClaudeJournalBoundDelivery(undefined, () => attempt.published),
    published: false,
    cancelled: false,
    exitProven: false,
    finished,
    finish
  }
  return attempt
}
