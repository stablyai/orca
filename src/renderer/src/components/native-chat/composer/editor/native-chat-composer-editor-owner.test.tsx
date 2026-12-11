// @vitest-environment happy-dom
import { createRef } from 'react'
import { act, cleanup, render, within } from '@testing-library/react'
import { Editor } from '@tiptap/react'
import { TextSelection } from '@tiptap/pm/state'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NativeChatPromptEditor } from './NativeChatPromptEditor'
import { NativeChatComposerEditorOwner } from './native-chat-composer-editor-owner'
import type { NativeChatComposerInput } from './native-chat-composer-input'
import { promptTextContent } from './native-chat-prompt-document-text'
import { promptTextOffset, promptTextPosition } from './native-chat-prompt-document'
import { updateNativeChatComposerDraft } from '../../drafts/native-chat-composer-draft-store'
import { clearNativeChatComposerDraftsForTests } from '../../drafts/native-chat-draft-reset'

afterEach(() => {
  cleanup()
  clearNativeChatComposerDraftsForTests()
})

function writeDraft(scope: string, text: string): void {
  updateNativeChatComposerDraft(scope, { text, document: promptTextContent(text) }, 'immediate')
}

function mountedEditor(container: HTMLElement): Editor {
  const textbox = within(container).getByRole('textbox')
  // Tiptap exposes its editor on the ProseMirror root element.
  if (!('editor' in textbox) || !(textbox.editor instanceof Editor)) {
    throw new Error('prompt editor not mounted')
  }
  return textbox.editor
}

function setup(scope = 'scope-a', text = 'hello world', sideChat = false) {
  writeDraft(scope, text)
  writeDraft('scope-b', 'other draft')
  const props = {
    inputRef: createRef<NativeChatComposerInput>(),
    disabled: false,
    placeholder: 'Message',
    onChange: vi.fn(),
    onSelect: vi.fn()
  }
  const show = (scopeKey: string, initialValue: string) => (
    <NativeChatComposerEditorOwner>
      <NativeChatPromptEditor
        {...props}
        scopeKey={scopeKey}
        initialValue={initialValue}
        sideChat={sideChat}
      />
    </NativeChatComposerEditorOwner>
  )
  const view = render(show(scope, text))
  return {
    editor: mountedEditor(view.container),
    switchTo: (scopeKey: string, text: string) => view.rerender(show(scopeKey, text)),
    // The group shows a terminal: no chat, so the slot and its owner unmount.
    reopenAfterNoChat: async (scopeKey: string, text: string, whileHidden?: () => void) => {
      view.rerender(null)
      await act(async () => {})
      whileHidden?.()
      view.rerender(show(scopeKey, text))
      return mountedEditor(view.container)
    }
  }
}

describe('shared main composer scope swaps', () => {
  it('restores the caret a chat had when its tab is shown again', () => {
    const { editor, switchTo } = setup()
    act(() => {
      editor.view.dispatch(
        editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 3, 7))
      )
    })

    switchTo('scope-b', 'other draft')
    expect(editor.state.doc.textContent).toBe('other draft')
    switchTo('scope-a', 'hello world')

    expect(editor.state.doc.textContent).toBe('hello world')
    expect(editor.state.selection.from).toBe(3)
    expect(editor.state.selection.to).toBe(7)
  })

  it('restores the caret after the group showed no chat in between', async () => {
    const { editor, reopenAfterNoChat } = setup()
    act(() => {
      editor.view.dispatch(editor.state.tr.insertText('!', editor.state.doc.content.size - 1))
      editor.view.dispatch(
        editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 3, 7))
      )
    })

    const reopened = await reopenAfterNoChat('scope-a', 'hello world!')

    expect(reopened).not.toBe(editor)
    expect(reopened.state.selection.from).toBe(3)
    expect(reopened.state.selection.to).toBe(7)
  })

  it('puts the caret at the end of a draft changed while its tab was hidden', () => {
    const { editor, switchTo } = setup()
    act(() => {
      editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 3)))
    })

    switchTo('scope-b', 'other draft')
    writeDraft('scope-a', 'hello world > quote')
    switchTo('scope-a', 'hello world > quote')

    expect(editor.state.selection.from).toBe(TextSelection.atEnd(editor.state.doc).from)
  })

  it('reopens at the end of a draft changed while the group showed no chat', async () => {
    const { editor, reopenAfterNoChat } = setup()
    act(() => {
      editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 3)))
    })

    const reopened = await reopenAfterNoChat('scope-a', 'hello world > quote', () =>
      writeDraft('scope-a', 'hello world > quote')
    )

    expect(reopened).not.toBe(editor)
    expect(reopened.state.selection.empty).toBe(true)
    expect(reopened.state.selection.from).toBe(TextSelection.atEnd(reopened.state.doc).from)
  })

  it('puts the caret at the end of a draft it has no caret for', () => {
    const { editor, switchTo } = setup()

    switchTo('scope-b', 'other draft')

    expect(editor.state.selection.empty).toBe(true)
    expect(editor.state.selection.from).toBe(TextSelection.atEnd(editor.state.doc).from)
  })

  it('keeps the caret of a side-chat draft, whose pill comes back as text', () => {
    const { editor, switchTo } = setup('scope-a', '/btw hello world', true)
    expect(editor.state.doc.firstChild?.childCount).toBe(2)
    const afterHello = promptTextPosition(editor.state.doc, '/btw hello'.length)
    act(() => {
      editor.view.dispatch(
        editor.state.tr.setSelection(TextSelection.create(editor.state.doc, afterHello))
      )
    })

    switchTo('scope-b', 'other draft')
    switchTo('scope-a', '/btw hello world')

    expect(promptTextOffset(editor.state.doc, editor.state.selection.head)).toBe(
      '/btw hello'.length
    )
  })

  it('does not reapply a loaded draft start position over the restored caret', () => {
    const text = 'loaded draft'
    updateNativeChatComposerDraft(
      'scope-loaded',
      { text, document: promptTextContent(text) },
      'immediate',
      undefined,
      { at: 'start', pending: true }
    )
    const { editor, switchTo } = setup('scope-loaded', text)
    expect(editor.state.selection.from).toBe(1)
    act(() => {
      editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 7)))
    })

    switchTo('scope-b', 'other draft')
    switchTo('scope-loaded', text)

    expect(editor.state.selection.from).toBe(7)
  })
})
