// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import StarterKit from '@tiptap/starter-kit'
import { expect, it } from 'vitest'
import { createNativeChatPromptInput } from './native-chat-prompt-input-adapter'
import { createPromptTextPositionTracking } from './native-chat-prompt-text-position'

function composerInput(editor: Editor) {
  return createNativeChatPromptInput({
    editor,
    scopeKey: undefined,
    adopted: { current: undefined },
    applyPosition: () => {},
    textPositions: createPromptTextPositionTracking()
  })
}

it('rejects a late rewrite even after an undo restores the original text', ({ onTestFinished }) => {
  const editor = new Editor({ extensions: [StarterKit] })
  onTestFinished(() => editor.destroy())
  const input = composerInput(editor)
  editor.commands.insertContent('before draft after')
  input.setSelectionRange(7, 12)
  const pending = input.captureRewrite!()!
  expect(pending.text).toBe('draft')
  editor.view.dispatch(closeHistory(editor.state.tr))
  editor.commands.insertContent('new')
  editor.commands.undo()
  expect(input.value).toBe('before draft after')
  expect(pending.replace('late')).toBe(false)
  expect(input.value).toBe('before draft after')
})

it('keeps undo within the new draft after a held answer', ({ onTestFinished }) => {
  const editor = new Editor({ extensions: [StarterKit] })
  onTestFinished(() => editor.destroy())
  const input = composerInput(editor)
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
