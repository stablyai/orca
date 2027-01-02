import { createStructuredQuestionProjection } from '#shared/native-chat/transcript/messages/structured-agent-question-projection'
import { projectStructuredAgentStartItem } from '#shared/native-chat/transcript/messages/structured-agent-start-projection'
import {
  projectAutomationRunNotStartedItem,
  projectAutomationSavedItem,
  projectBotItemNoteItem
} from '#shared/structured-automation-saved-projection'

export const mobileStructuredTranscript = createStructuredQuestionProjection(
  (item) =>
    projectAutomationRunNotStartedItem(item) ??
    projectAutomationSavedItem(item) ??
    projectBotItemNoteItem(item) ??
    projectStructuredAgentStartItem(item)
)
