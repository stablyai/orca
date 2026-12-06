// @vitest-environment happy-dom
import { createRef } from 'react'
import { act, cleanup, render, within } from '@testing-library/react'
import { Editor } from '@tiptap/react'
import { TextSelection } from '@tiptap/pm/state'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NativeChatPromptEditor } from './NativeChatPromptEditor'
import { NativeChatComposerEditorOwner } from './native-chat-composer-editor-owner'
import type { NativeChatComposerInput } from './native-chat-composer-input'
import { nativeChatPromptPillKey } from './native-chat-prompt-pill-keys'
import { removeImageWithReferences } from './native-chat-composer-image-references'
import { promptTextContent } from './native-chat-prompt-document-text'
import { imageReferenceToken } from '../../../../../../shared/native-chat/attachments/native-chat-image-reference'
import {
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '../../drafts/native-chat-composer-draft-store'
import { clearNativeChatComposerDraftsForTests } from '../../drafts/native-chat-draft-reset'
import {
  addNativeChatPendingAttachment,
  nativeChatPendingAttachmentSnapshot
} from '../../attachments/chips/native-chat-pending-attachment-cache'
import { pendingClipboardImages } from '../../attachments/chips/native-chat-pending-attachment-scopes'

afterEach(() => {
  cleanup()
  clearNativeChatComposerDraftsForTests()
  pendingClipboardImages.clear()
})

function mountedEditor(container: HTMLElement): Editor {
  const textbox = within(container).getByRole('textbox')
  if (!('editor' in textbox) || !(textbox.editor instanceof Editor)) {
    throw new Error('prompt editor not mounted')
  }
  return textbox.editor
}

function writeDraft(scope: string, text: string, imageIds: readonly string[]): void {
  updateNativeChatComposerDraft(
    scope,
    {
      text,
      document: promptTextContent(text),
      images: imageIds.map((id) => ({ id, path: `/tmp/${id}.png` }))
    },
    'immediate'
  )
}

function setup(
  scope: string,
  text: string,
  imageIds: readonly string[],
  imageRow: readonly string[] = imageIds
) {
  writeDraft(scope, text, imageIds)
  const inputRef = createRef<NativeChatComposerInput>()
  const onRemove = vi.fn((id: string) => {
    removeImageWithReferences(scope, inputRef.current, id)
  })
  const show = (scopeKey: string, initialValue: string, row: readonly string[]) => (
    <NativeChatComposerEditorOwner>
      <NativeChatPromptEditor
        scopeKey={scopeKey}
        imageRow={row}
        inputRef={inputRef}
        initialValue={initialValue}
        disabled={false}
        placeholder="Message"
        onChange={vi.fn()}
        onSelect={vi.fn()}
        onRemoveImageAttachment={onRemove}
      />
    </NativeChatComposerEditorOwner>
  )
  const view = render(show(scope, text, imageRow))
  return {
    editor: mountedEditor(view.container),
    input: inputRef.current!,
    onRemove,
    rerenderScope: (scopeKey: string, nextText: string, row: readonly string[]) =>
      view.rerender(show(scopeKey, nextText, row))
  }
}

describe('image reference pill deletion', () => {
  it('removes the attachment when the sole inline pill is deleted with Backspace', () => {
    const scope = 'scope-sole-backspace'
    const text = `look at ${imageReferenceToken('img-1')}`
    const { editor } = setup(scope, text, ['img-1'])

    act(() => {
      editor.view.dispatch(editor.state.tr.setSelection(TextSelection.atEnd(editor.state.doc)))
      expect(nativeChatPromptPillKey(editor.view, 'Backspace')).toBe(true)
    })

    expect(readNativeChatComposerDraft(scope).images).toEqual([])
  })

  it('removes a pending clipboard image when its sole inline pill is deleted', () => {
    const scope = 'scope-pending-delete'
    const text = `${imageReferenceToken('pending-1')} check`
    addNativeChatPendingAttachment(scope, { id: 'pending-1', path: '', pending: true })
    pendingClipboardImages.set('pending-1', 'pending')
    const { editor } = setup(scope, text, [], ['pending-1'])

    act(() => {
      editor.view.dispatch(editor.state.tr.setSelection(TextSelection.atStart(editor.state.doc)))
      expect(nativeChatPromptPillKey(editor.view, 'Delete')).toBe(true)
    })

    expect(nativeChatPendingAttachmentSnapshot(scope)).toEqual([])
    expect(pendingClipboardImages.get('pending-1')).toBe('removed')
  })

  it('keeps the attachment while another pill references it, then removes it on the last deletion', () => {
    const scope = 'scope-duplicate-pills'
    const token = imageReferenceToken('img-1')
    const { editor } = setup(scope, `${token} and ${token}`, ['img-1'])

    act(() => {
      editor.view.dispatch(editor.state.tr.setSelection(TextSelection.atStart(editor.state.doc)))
      expect(nativeChatPromptPillKey(editor.view, 'Delete')).toBe(true)
    })
    expect(readNativeChatComposerDraft(scope).images.map(({ id }) => id)).toEqual(['img-1'])

    act(() => {
      editor.view.dispatch(editor.state.tr.setSelection(TextSelection.atEnd(editor.state.doc)))
      expect(nativeChatPromptPillKey(editor.view, 'Backspace')).toBe(true)
    })
    expect(readNativeChatComposerDraft(scope).images).toEqual([])
  })

  it('removes all referenced attachments on select-all delete without duplicate calls', () => {
    const scope = 'scope-select-all'
    const text = `${imageReferenceToken('img-1')} ${imageReferenceToken('img-2')} ${imageReferenceToken('img-1')}`
    const { editor, onRemove } = setup(scope, text, ['img-1', 'img-2'])

    act(() => {
      editor.commands.selectAll()
      editor.commands.deleteSelection()
    })

    expect(readNativeChatComposerDraft(scope).images).toEqual([])
    expect(onRemove.mock.calls.map(([id]) => id)).toEqual(['img-1', 'img-2'])
  })

  it('removes the attachment when a range containing its sole pill is replaced by typed text', () => {
    const scope = 'scope-range-replace'
    const text = `before ${imageReferenceToken('img-1')} after`
    const { editor } = setup(scope, text, ['img-1'])

    act(() => {
      editor.view.dispatch(
        editor.state.tr.insertText('replaced', 1, editor.state.doc.content.size - 1)
      )
    })

    expect(editor.state.doc.textContent).toBe('replaced')
    expect(readNativeChatComposerDraft(scope).images).toEqual([])
  })

  it('does not re-trigger attachment removal when thumbnail close removes the pill', () => {
    const scope = 'scope-thumbnail-close'
    const { input, onRemove } = setup(scope, `${imageReferenceToken('img-1')} note`, ['img-1'])

    act(() => {
      removeImageWithReferences(scope, input, 'img-1')
    })

    expect(input.value).toBe('note')
    expect(readNativeChatComposerDraft(scope).images).toEqual([])
    expect(onRemove).not.toHaveBeenCalled()
  })

  it('does not remove attachments on scope swaps, programmatic clears, or edits beside unreferenced images', () => {
    const scopeA = 'scope-a'
    const scopeB = 'scope-b'
    writeDraft(scopeB, 'other chat', [])
    const text = `hello ${imageReferenceToken('img-1')}`
    const { editor, input, onRemove, rerenderScope } = setup(scopeA, text, [
      'img-1',
      'img-unreferenced'
    ])

    // Editing unrelated text keeps both referenced and unreferenced attachments.
    act(() => {
      editor.view.dispatch(editor.state.tr.insertText('!', 1))
    })
    expect(readNativeChatComposerDraft(scopeA).images.map(({ id }) => id)).toEqual([
      'img-1',
      'img-unreferenced'
    ])

    // Swapping to another chat scope does not delete scopeA's attachments.
    rerenderScope(scopeB, 'other chat', [])
    expect(readNativeChatComposerDraft(scopeA).images.map(({ id }) => id)).toEqual([
      'img-1',
      'img-unreferenced'
    ])

    // Switching back and clearing programmatically (as send/hydration does) does not call onRemove.
    rerenderScope(scopeA, `!${text}`, ['img-1', 'img-unreferenced'])
    act(() => {
      input.value = ''
    })
    expect(onRemove).not.toHaveBeenCalled()
    expect(readNativeChatComposerDraft(scopeA).images.map(({ id }) => id)).toEqual([
      'img-1',
      'img-unreferenced'
    ])
  })
})
