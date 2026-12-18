// @vitest-environment happy-dom
import { Editor } from '@tiptap/react'
import { describe, expect, it } from 'vitest'
import type { NativeChatComposerInput } from './native-chat-composer-input'
import { handleNativeChatListKey } from './native-chat-composer-list-keys'
import {
  continueListAtEnter,
  markdownTextEditFromListChange
} from './native-chat-markdown-list-lines'
import { applyPromptTextChanges, promptText } from './native-chat-prompt-document'
import { nativeChatPromptExtensions } from './native-chat-prompt-extensions'
import { FILE_REFERENCE_NODE, promptTextContent } from './native-chat-prompt-document-text'

describe('applyPromptTextChanges', () => {
  it('adds the next item and renumbers below it in the plain-text document', () => {
    const editor = new Editor({
      extensions: nativeChatPromptExtensions(),
      content: promptTextContent('1. a\n2. b')
    })
    const change = continueListAtEnter(promptText(editor.state.doc), 4)!
    applyPromptTextChanges(editor, markdownTextEditFromListChange(change))
    expect(promptText(editor.state.doc)).toBe('1. a\n2. \n3. b')
    expect(editor.state.doc.childCount).toBe(3)
    expect(editor.state.selection.from).toBe(editor.state.doc.child(0).nodeSize + 1 + 3)
    editor.destroy()
  })
})

describe('list enter beside a file pill', () => {
  it('keeps Enter when a list renumber would edit inside a file pill', () => {
    const before = '1. a @"notes\n2. b"'
    const editor = new Editor({
      extensions: nativeChatPromptExtensions(),
      content: {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [
              { type: 'text', text: '1. a ' },
              {
                type: FILE_REFERENCE_NODE,
                attrs: { token: '@"notes\n2. b"', path: 'notes\n2. b' }
              }
            ]
          }
        ]
      }
    })
    expect(promptText(editor.state.doc)).toBe(before)
    let prevented = false
    const input: NativeChatComposerInput = {
      get value() {
        return promptText(editor.state.doc)
      },
      selectionStart: 4,
      selectionEnd: 4,
      disabled: false,
      focus() {},
      select() {},
      setSelectionRange() {},
      applyTextChange: (change) =>
        applyPromptTextChanges(editor, markdownTextEditFromListChange(change))
    }
    expect(
      handleNativeChatListKey(
        {
          key: 'Enter',
          altKey: false,
          ctrlKey: false,
          metaKey: false,
          shiftKey: false,
          preventDefault(): void {
            prevented = true
          }
        },
        input
      )
    ).toBe(true)
    expect(prevented).toBe(true)
    expect(promptText(editor.state.doc)).toBe(before)
    editor.destroy()
  })
})
