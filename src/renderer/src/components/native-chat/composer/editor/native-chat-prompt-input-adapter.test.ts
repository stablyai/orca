// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import StarterKit from '@tiptap/starter-kit'
import { expect, it } from 'vitest'
import { createNativeChatPromptInput } from './native-chat-prompt-input-adapter'
import { createPromptTextPositionTracking } from './native-chat-prompt-text-position'

it('keeps undo within the new draft after a held answer', ({ onTestFinished }) => {
  const editor = new Editor({ extensions: [StarterKit] })
  onTestFinished(() => editor.destroy())
  const input = createNativeChatPromptInput({
    editor,
    scopeKey: undefined,
    adopted: { current: undefined },
    applyPosition: () => {},
    textPositions: createPromptTextPositionTracking(),
    hasUserCaret: () => false
  })
  editor.commands.insertContent('first answer')
  editor.view.dispatch(closeHistory(editor.state.tr))
  input.clearValueAndResetUndoHistory!()
  expect(input.value).toBe('')
  editor.commands.insertContent('second answer')
  editor.commands.undo()
  expect(input.value).toBe('')
  editor.commands.undo()
  expect(input.value).toBe('')
})
