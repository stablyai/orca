// @vitest-environment happy-dom
import { createRef, useLayoutEffect } from 'react'
import { act, cleanup, render, within } from '@testing-library/react'
import { Editor } from '@tiptap/react'
import { TextSelection } from '@tiptap/pm/state'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { botMentionToken } from '../../../../../../shared/bots/bot-mention-context'
import { NativeChatPromptEditor } from './NativeChatPromptEditor'
import { NativeChatComposerEditorOwner } from './native-chat-composer-editor-owner'
import type { NativeChatComposerInput } from './native-chat-composer-input'
import { promptTextContent } from './native-chat-prompt-document-text'
import { promptText, promptTextOffset, promptTextPosition } from './native-chat-prompt-document'
import {
  openNativeChatEditDraft,
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '../../drafts/native-chat-composer-draft-store'
import { useNativeChatDraft } from '../../drafts/use-native-chat-draft'
import { closeNativeChatEditDraft } from '../../drafts/native-chat-composer-draft-memory'
import { clearNativeChatComposerDraftsForTests } from '../../drafts/native-chat-draft-reset'
import { hydrateNativeChatComposerDrafts } from '../../drafts/native-chat-composer-draft-load'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests
} from '../../drafts/native-chat-composer-draft-storage'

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
    inputRef: props.inputRef,
    switchTo: (scopeKey: string, text: string) => view.rerender(show(scopeKey, text)),
    // A prompt card takes the composer's place; the owner keeps its editor.
    hideComposer: () =>
      view.rerender(<NativeChatComposerEditorOwner>{null}</NativeChatComposerEditorOwner>),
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

  it('counts a click or key as placing the caret, each chat for itself', () => {
    const { editor, inputRef, switchTo } = setup()
    expect(inputRef.current?.hasUserCaret?.()).toBe(false)
    act(() => void editor.view.dom.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })))
    expect(inputRef.current?.hasUserCaret?.()).toBe(true)

    switchTo('scope-b', 'other draft')
    expect(inputRef.current?.hasUserCaret?.()).toBe(false)
    act(() => void editor.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home' })))
    expect(inputRef.current?.hasUserCaret?.()).toBe(true)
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

  const mention = botMentionToken({ id: 'ada', name: 'Ada' })
  function savedDraft(text: string): void {
    const storage = createMemoryNativeChatComposerDraftStorage()
    storage.drafts.set('scope-loaded', {
      text,
      document: promptTextContent(text),
      images: [],
      savedAt: 1
    })
    setNativeChatComposerDraftStorageForTests(storage)
  }

  it.each(['half written', `ask ${mention}`])(
    'opens a saved draft at its end, and keeps a caret moved after that: %s',
    async (text) => {
      savedDraft(text)
      await hydrateNativeChatComposerDrafts()
      const { editor, switchTo } = setup('scope-b', 'other draft')
      switchTo('scope-loaded', text)
      expect(editor.state.selection.from).toBe(TextSelection.atEnd(editor.state.doc).from)
      expect(promptText(editor.state.doc)).toBe(text)

      act(() => {
        editor.view.dispatch(
          editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 3))
        )
      })
      switchTo('scope-b', 'other draft')
      switchTo('scope-loaded', text)
      expect(editor.state.selection.from).toBe(3)
    }
  )

  it.each([false, true])(
    'puts the caret after a saved draft that loads into an open box (clicked: %s)',
    async (clicked) => {
      savedDraft('half written')
      const { editor, inputRef, switchTo } = setup('scope-b', 'other draft')
      switchTo('scope-loaded', '')
      if (clicked) {
        act(() => {
          editor.view.dispatch(
            editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 1))
          )
        })
      }
      await hydrateNativeChatComposerDrafts()
      act(() => {
        inputRef.current!.value = 'half written'
      })
      expect(editor.state.selection.from).toBe(TextSelection.atEnd(editor.state.doc).from)
    }
  )
})

describe('undo after a scope swap', () => {
  it.each([true, false])(
    "never brings back the last chat's draft (composer shown during the swap: %s)",
    (shown) => {
      const { editor, switchTo, hideComposer } = setup('scope-a', '')
      act(() => {
        editor.view.dispatch(editor.state.tr.insertText('secret a'))
      })
      if (!shown) {
        hideComposer()
      }
      switchTo('scope-b', 'other draft')

      act(() => {
        editor.commands.undo()
      })

      expect(promptText(editor.state.doc)).toBe('other draft')
      expect(readNativeChatComposerDraft('scope-b').text).toBe('other draft')
      expect(readNativeChatComposerDraft('scope-a').text).toBe('secret a')
    }
  )
})

describe('queued edit draft disposal lifecycle', () => {
  it('does not throw when closing an active queued-edit draft while its composer is still mounted', () => {
    const scopeKey = 'queued-edit:test-1'
    openNativeChatEditDraft(scopeKey, {
      text: 'queued message',
      document: promptTextContent('queued message'),
      images: []
    })
    const inputRef = createRef<NativeChatComposerInput>()
    const onChange = vi.fn()
    const onSelect = vi.fn()

    function QueuedEditField(): React.JSX.Element {
      const { draft } = useNativeChatDraft(scopeKey, () => false)
      useLayoutEffect(() => {
        const textarea = inputRef.current
        if (textarea && textarea.value !== draft) {
          textarea.value = draft
        }
      }, [draft])
      return (
        <NativeChatPromptEditor
          scopeKey={scopeKey}
          inputRef={inputRef}
          initialValue={draft}
          disabled={false}
          placeholder="Edit message"
          onChange={onChange}
          onSelect={onSelect}
        />
      )
    }

    render(
      <NativeChatComposerEditorOwner>
        <QueuedEditField />
      </NativeChatComposerEditorOwner>
    )

    const input = inputRef.current
    expect(input).not.toBeNull()
    expect(input?.value).toBe('queued message')

    expect(() => {
      act(() => {
        closeNativeChatEditDraft(scopeKey)
      })
    }).not.toThrow()
  })

  it('ignores mutations on a stale input adapter after its editor is destroyed', () => {
    const scopeKey = 'queued-edit:test-2'
    openNativeChatEditDraft(scopeKey, {
      text: 'queued message',
      document: promptTextContent('queued message'),
      images: []
    })
    const inputRef = createRef<NativeChatComposerInput>()
    render(
      <NativeChatComposerEditorOwner>
        <NativeChatPromptEditor
          scopeKey={scopeKey}
          inputRef={inputRef}
          initialValue="queued message"
          disabled={false}
          placeholder="Edit message"
          onChange={vi.fn()}
          onSelect={vi.fn()}
        />
      </NativeChatComposerEditorOwner>
    )

    const staleInput = inputRef.current!
    act(() => {
      closeNativeChatEditDraft(scopeKey)
    })

    expect(() => {
      staleInput.value = ''
      staleInput.value = 'updated text'
      staleInput.disabled = true
      staleInput.select()
      staleInput.setSelectionRange(0, 1)
      staleInput.insertText!('abc')
      staleInput.insertSkill!(0, 0, '/skill', '/path')
      staleInput.insertMention!(0, 0, '@file')
      staleInput.insertFileReferences!(['foo.ts'])
      staleInput.insertAgentReferences!([
        { label: 'bot', address: 'bot@local', hostKey: 'local', agentType: 'claude' }
      ])
      staleInput.applyTextEdit!({
        changes: [{ from: 0, to: 0, text: 'x' }],
        selection: { start: 1, end: 1 }
      })
      staleInput.pillSideChatCommand!()
      staleInput.removeImageReferences!('img-1')
      staleInput.stagePastedText!('paste-1')
      staleInput.focus()
    }).not.toThrow()
    expect(staleInput.disabled).toBe(true)
    expect(staleInput.value).toBe('queued message')
  })
})

describe('props that change during an IME composition', () => {
  const SUGGESTION = 'Issueとして出しておいて'
  type Look = { placeholder: string; className?: string }

  function setupEmptyComposer() {
    const props = {
      inputRef: createRef<NativeChatComposerInput>(),
      disabled: false,
      scopeKey: 'scope',
      initialValue: '',
      onChange: vi.fn(),
      onSelect: vi.fn()
    }
    const show = (look: Look) => (
      <NativeChatComposerEditorOwner>
        <NativeChatPromptEditor {...props} {...look} />
      </NativeChatComposerEditorOwner>
    )
    const view = render(show({ placeholder: SUGGESTION }))
    return {
      editor: mountedEditor(view.container),
      restyle: (look: Look) => view.rerender(show(look))
    }
  }

  // The draft is no longer empty, so the suggestion gives way to the plain hint, or to a room's
  // paler hint, which also changes the box's class.
  it.each<Look>([{ placeholder: 'Message' }, { placeholder: 'Ask anything', className: 'hint' }])(
    'keeps the caret after the first IME commit when the reply suggestion leaves (#66451): %o',
    (look) => {
      const { editor, restyle } = setupEmptyComposer()
      const pm = editor.view
      pm.focus()
      pm.dom.dispatchEvent(new CompositionEvent('compositionstart'))
      // ProseMirror has read the converted clause, which the IME keeps selected.
      act(() => pm.dispatch(pm.state.tr.insertText('最初に')))
      act(() => pm.dispatch(pm.state.tr.setSelection(TextSelection.create(pm.state.doc, 1, 4))))
      restyle(look)

      // The commit collapses the caret; browsers deliver selectionchange as a later task.
      const holdSelectionChange = (event: Event): void => event.stopImmediatePropagation()
      document.addEventListener('selectionchange', holdSelectionChange, true)
      document.getSelection()!.collapse(pm.dom.querySelector('p')!.firstChild!, 3)
      pm.dom.dispatchEvent(new CompositionEvent('compositionend', { data: '最初に' }))
      document.removeEventListener('selectionchange', holdSelectionChange, true)
      act(() => {
        document.dispatchEvent(new Event('selectionchange'))
      })

      expect(document.getSelection()!.isCollapsed).toBe(true)
      expect(pm.state.selection.empty).toBe(true)
      expect(pm.state.selection.head).toBe(4)
      expect(pm.dom.getAttribute('aria-label')).toBe(look.placeholder)
    }
  )

  it('keeps the caret collapsed when props update on compositionend before selectionchange (#67801)', () => {
    const { editor, restyle } = setupEmptyComposer()
    const pm = editor.view
    pm.focus()
    act(() => pm.dispatch(pm.state.tr.insertText('テスト ')))
    pm.dom.dispatchEvent(new CompositionEvent('compositionstart'))
    act(() => pm.dispatch(pm.state.tr.insertText('日本語', 5)))
    act(() => pm.dispatch(pm.state.tr.setSelection(TextSelection.create(pm.state.doc, 5, 8))))

    const holdSelectionChange = (event: Event): void => event.stopImmediatePropagation()
    document.addEventListener('selectionchange', holdSelectionChange, true)
    try {
      document.getSelection()!.collapse(pm.dom.querySelector('p')!.firstChild!, 7)
      pm.dom.dispatchEvent(new CompositionEvent('compositionend', { data: '日本語' }))
      // ProseMirror has cleared view.composing, while selectionchange has not fired yet.
      restyle({ placeholder: 'Message' })
    } finally {
      document.removeEventListener('selectionchange', holdSelectionChange, true)
    }
    act(() => {
      document.dispatchEvent(new Event('selectionchange'))
    })

    expect(document.getSelection()!.isCollapsed).toBe(true)
    expect(pm.state.selection.empty).toBe(true)
    expect(pm.state.selection.head).toBe(8)
    expect(pm.dom.getAttribute('aria-label')).toBe('Message')
  })
})
