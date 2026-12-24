// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import { TextSelection } from '@tiptap/pm/state'
import StarterKit from '@tiptap/starter-kit'
import { expect, it } from 'vitest'
import { nativeChatPromptPills } from './native-chat-prompt-document'
import { createNativeChatPromptInput } from './native-chat-prompt-input-adapter'
import { createPromptTextPositionTracking } from './native-chat-prompt-text-position'

it('keeps concurrent attachments ordered through typing and deletion without redirecting a backwards selection or grouping undo', ({
  onTestFinished
}) => {
  const textPositions = createPromptTextPositionTracking()
  const editor = new Editor({
    extensions: [StarterKit, ...nativeChatPromptPills],
    content: '<p>abcd</p>',
    onTransaction: ({ transaction, appendedTransactions }) =>
      textPositions.apply([transaction, ...appendedTransactions])
  })
  onTestFinished(() => editor.destroy())
  const input = createNativeChatPromptInput({
    editor,
    textPositions,
    applyPosition: () => {},
    scopeKey: undefined,
    adopted: { current: undefined },
    hasUserCaret: () => false
  })
  editor.commands.setTextSelection(3)
  const first = input.captureInsertion!()!
  const second = input.captureInsertion!()!
  editor.commands.insertContent('xyz')
  editor.view.dispatch(editor.state.tr.insertText('!', 1))
  expect(input.value).toBe('!abxyzcd')
  editor.view.dispatch(editor.state.tr.delete(3, 5))
  expect(input.value).toBe('!ayzcd')
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 7, 5)))
  second.insert(['/b.mov'])
  second.dispose()
  first.insert(['/a.mov'])
  first.dispose()
  expect(input.value).toBe('!a@/a.mov @/b.mov yzcd')
  expect(
    editor.state.doc.firstChild?.content.content
      .filter((node) => node.isAtom && !node.isText)
      .map((node) => node.attrs.path)
  ).toEqual(['/a.mov', '/b.mov'])
  expect([editor.state.selection.anchor, editor.state.selection.head]).toEqual([11, 9])
  editor.commands.insertContent('!')
  expect(input.value).toBe('!a@/a.mov @/b.mov yz!')
  editor.commands.undo()
  expect(input.value).toBe('!a@/a.mov @/b.mov yzcd')
  editor.commands.undo()
  expect(input.value).toBe('!a@/b.mov yzcd')
  editor.commands.undo()
  expect(input.value).toBe('!ayzcd')
  const cleared = input.captureInsertion!()!
  input.value = ''
  editor.commands.insertContent('next')
  cleared.insert(['/c.mov'])
  cleared.dispose()
  expect(input.value).toBe('@/c.mov next')
  editor.commands.setTextSelection(1)
  const earlier = input.captureInsertion!()!
  const later = input.captureInsertion!()!
  earlier.insert(['/first.mov'])
  earlier.dispose()
  editor.commands.undo()
  expect(input.value).toBe('@/c.mov next')
  editor.commands.redo()
  later.insert(['/second.mov'])
  later.dispose()
  expect(input.value).toBe('@/first.mov @/second.mov @/c.mov next')
})

it('leaves room for a file still uploading between two that finished together', ({
  onTestFinished
}) => {
  const textPositions = createPromptTextPositionTracking()
  const editor = new Editor({
    extensions: [StarterKit, ...nativeChatPromptPills],
    content: '<p>ab</p>',
    onTransaction: ({ transaction, appendedTransactions }) =>
      textPositions.apply([transaction, ...appendedTransactions])
  })
  onTestFinished(() => editor.destroy())
  const input = createNativeChatPromptInput({
    editor,
    textPositions,
    applyPosition: () => {},
    scopeKey: undefined,
    adopted: { current: undefined }
  })
  editor.commands.setTextSelection(2)
  const drop = input.captureInsertion!()!
  const [first, second, pending, last] = [
    drop.reserve(),
    drop.reserve(),
    drop.reserve(),
    drop.reserve()
  ]
  const finished = [first, second, last]
  first.insert(['/1.mov', '/2.mov', '/4.mov'], finished)
  finished.forEach((p) => p.dispose())
  pending.insert(['/3.mov'])
  pending.dispose()
  expect(input.value).toBe('a@/1.mov @/2.mov @/3.mov @/4.mov b')
  editor.commands.undo()
  expect(input.value).toBe('a@/1.mov @/2.mov @/4.mov b')
  editor.commands.undo()
  expect(input.value).toBe('ab')
})
