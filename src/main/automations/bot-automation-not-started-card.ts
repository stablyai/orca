import type { AgentJournalAutomationRunNotStartedItem } from '../../shared/agent-journal-orca-card-items'
import { errorMessage } from '../../shared/errors/error-message'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import { BotSessionRefusedError } from '../bots/bot-session-refused-error'

// Shown word for word; bounded like the chat's other recorded errors.
const MAX_NOT_STARTED_ERROR_LENGTH = 2000

/** The card a run's chat shows when its prompt could not be sent. */
export function notStartedCard(
  fields: Pick<AgentJournalAutomationRunNotStartedItem, 'run' | 'actsFor' | 'text'>,
  error: unknown
): AgentJournalAutomationRunNotStartedItem {
  return {
    kind: 'automation-run-not-started',
    run: fields.run,
    actsFor: fields.actsFor,
    error: sliceAtCodeUnitLimit(errorMessage(error), MAX_NOT_STARTED_ERROR_LENGTH),
    ...(error instanceof BotSessionRefusedError ? { refusal: error.data.refusal } : {}),
    text: fields.text,
    at: Date.now()
  }
}
