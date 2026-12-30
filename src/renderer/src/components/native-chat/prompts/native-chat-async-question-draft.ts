import {
  readNativeChatViewMemory,
  type NativeChatViewTab
} from '../pane/ownership/native-chat-view-memory'
import type { NativeChatQuestionForm } from './native-chat-question-answer-draft'

export const ASYNC_FORM_PREFIX = 'async-question-form:'

export function hasAsyncQuestionDraft(tab: NativeChatViewTab, memoryKey: string): boolean {
  const form = readNativeChatViewMemory<NativeChatQuestionForm>(tab, ASYNC_FORM_PREFIX + memoryKey)
  return (
    form !== undefined &&
    (form.selections.some((picks) => picks.some((pick) => pick >= 0)) ||
      form.otherText.some((text) => text.trim().length > 0))
  )
}
