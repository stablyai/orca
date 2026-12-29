// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import {
  currentPromptSuggestionPreview,
  promptSuggestionPreviewKey,
  insertNativeChatPromptSuggestion
} from './native-chat-prompt-suggestion-accept'

it('drops an open preview when the chat, turn or draft changes before dismissal', () => {
  const preview = { scope: 'chat-a', id: 'turn-1', draft: 'mine' }
  const suggestion = { id: 'turn-1', text: 'private follow-up' }
  expect(currentPromptSuggestionPreview(preview, 'chat-a', 'mine', suggestion)).toBe(
    'private follow-up'
  )
  expect(currentPromptSuggestionPreview(preview, 'chat-b', 'mine', suggestion)).toBeUndefined()
  expect(
    currentPromptSuggestionPreview(preview, 'chat-a', 'mine', { id: 'turn-2', text: 'next' })
  ).toBeUndefined()
  expect(currentPromptSuggestionPreview(preview, 'chat-a', 'edited', suggestion)).toBeUndefined()
  expect(currentPromptSuggestionPreview(preview, 'chat-a', 'mine', null)).toBeUndefined()
})

it('rejects composing or modified preview keys and refuses insertion over a selected draft', () => {
  const space = new KeyboardEvent('keydown', { key: ' ', code: 'Space', ctrlKey: true })
  expect(promptSuggestionPreviewKey(space, false, () => true)).toBe(false)
  expect(promptSuggestionPreviewKey(space, false, () => false)).toBe(true)
  const modified = new KeyboardEvent('keydown', { key: ' ', ctrlKey: true, shiftKey: true })
  expect(promptSuggestionPreviewKey(modified, false, () => false)).toBe(false)
  const input = Object.assign(document.createElement('textarea'), {
    value: 'mine',
    insertText(text: string) {
      input.setRangeText(text)
    }
  })
  input.select()
  expect(insertNativeChatPromptSuggestion('replacement', input)).toBe(false)
  expect(input.value).toBe('mine')
  expect([input.selectionStart, input.selectionEnd]).toEqual([0, 4])
})
