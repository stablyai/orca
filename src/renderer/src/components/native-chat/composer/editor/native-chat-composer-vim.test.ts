// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import { fireEvent, render, renderHook } from '@testing-library/react'
import { createElement } from 'react'
import { expect, it, onTestFinished } from 'vitest'
import { useNativeChatComposerKeyDown } from './use-native-chat-composer-keydown'
import { useNativeChatComposerMount } from '../focus/native-chat-composer-mount'
import {
  readNativeChatReplyTarget,
  releaseNativeChatReplyScope,
  setNativeChatReplyTarget
} from '../reply/native-chat-reply-target'
import { useNativeChatStructuredComposerSend } from '../submit/use-native-chat-structured-composer-send'
import {
  openNativeChatEditDraft,
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '../../drafts/native-chat-composer-draft-store'
import { clearNativeChatComposerDraftsForTests } from '../../drafts/native-chat-draft-reset'
import { nativeChatPromptExtensions } from './native-chat-prompt-extensions'
import { promptTextContent } from './native-chat-prompt-document-text'
import { createNativeChatPromptInput } from './native-chat-prompt-input-adapter'
import { createPromptTextPositionTracking } from './native-chat-prompt-text-position'
import type { ComposerVimMode } from './native-chat-composer-vim'

function composer(text: string) {
  const editor = new Editor({
    extensions: nativeChatPromptExtensions(),
    content: promptTextContent(text)
  })
  onTestFinished(() => editor.destroy())
  let mode: ComposerVimMode = 'INSERT'
  const input = createNativeChatPromptInput({
    editor,
    adopted: { current: undefined },
    textPositions: createPromptTextPositionTracking(),
    scopeKey: undefined,
    applyPosition: () => {},
    onVimModeChange: (value) => {
      mode = value
    }
  })
  const press = (key: string, options: KeyboardEventInit = {}) =>
    input.handleVimKey!(new KeyboardEvent('keydown', { key, ...options }))
  const keys = (...commands: string[]) => {
    for (const key of commands) {
      expect(press(key), key).toBe(true)
    }
  }
  return { editor, input, keys, press, mode: () => mode }
}

const scope = 'agent-session:vim'
const noop = () => {}

it('routes Escape through IME, picker, Vim and local cancellation before allowing a stop', () => {
  const { input, mode } = composer('draft')
  const actions: string[] = []
  setNativeChatReplyTarget(scope, { id: 'reply', messageId: '1', author: 'agent', excerpt: 'Hi' })
  onTestFinished(() => releaseNativeChatReplyScope(scope))
  function Prompt({ picker = false, editing = false, images = false }) {
    const onKeyDownCapture = useNativeChatComposerKeyDown({
      inputRef: { current: input },
      autocomplete: picker ? { mode: 'mention', query: '', triggerKey: '@' } : { mode: 'none' },
      mentionFiles: { files: [], loading: false, failed: false },
      activeSuggestion: 0,
      draft: input.value,
      hasAttachments: images,
      isComposing: () => false,
      completeMention: noop,
      completePickerItem: noop,
      dispatchPickerCommand: noop,
      dismissPicker: () => actions.push('picker'),
      cancelEdit: editing ? () => actions.push('cancel') : undefined,
      interrupt: () => actions.push('stop'),
      send: (intent) => actions.push(intent?.alternate ? 'alternate' : 'send'),
      setActiveSuggestion: noop,
      setDraft: noop,
      setCaret: noop
    })
    return createElement('div', { onKeyDownCapture, 'data-native-chat-composer-scope': scope })
  }
  const view = render(createElement(Prompt, { picker: true }))
  onTestFinished(view.unmount)
  const key = (key: string, options: KeyboardEventInit = {}) =>
    fireEvent.keyDown(view.container.firstElementChild!, { key, ...options })
  key('Escape', { isComposing: true })
  expect(actions).toEqual([])
  key('Escape')
  expect(actions).toEqual(['picker'])
  view.rerender(createElement(Prompt, { editing: true }))
  key('Escape', { isComposing: true })
  expect(mode()).toBe('INSERT')
  key('Escape')
  expect(mode()).toBe('NORMAL')
  key('d')
  key('Escape')
  key('v')
  expect(mode()).toBe('VISUAL')
  key('Escape')
  key('Escape', { repeat: true })
  expect(readNativeChatReplyTarget(scope)?.id).toBe('reply')
  key('Escape')
  expect(readNativeChatReplyTarget(scope)).toBeNull()
  key('Escape')
  expect(actions).toEqual(['picker', 'cancel'])
  view.rerender(createElement(Prompt, {}))
  key('Escape')
  key('Enter', { shiftKey: true })
  key('Enter')
  key('Enter', { ctrlKey: true, metaKey: true })
  key('d')
  key('d')
  expect(input.value).toBe('')
  view.rerender(createElement(Prompt, { images: true }))
  key('Escape')
  expect(actions).toEqual(['picker', 'cancel', 'send', 'alternate'])
  view.rerender(createElement(Prompt, {}))
  key('Escape')
  expect(actions.at(-1)).toBe('stop')
})

it('moves by whole characters and retains the desired column across short lines', () => {
  const { input, keys, mode } = composer('a👩‍💻b cd\nx\n12345')
  keys('Escape', 'l', 'a')
  expect(mode()).toBe('INSERT')
  expect(input.selectionStart).toBe(6)
  keys('Escape', 'h', 'w', 'w', 'w', 'j', 'j')
  expect(input.selectionStart).toBe(17)
  keys('k', 'k', 'b', '$', 'i')
  expect(input.selectionStart).toBe(9)
  keys('Escape', '0', 'w', 'b')
  expect(input.selectionStart).toBe(0)
})

it('keeps rich line copies intact and makes consecutive edits separate undo steps', () => {
  const { input, keys, press, editor } = composer('one two\nlast')
  input.insertSkill!(0, 0, '/review', '/skills/review')
  keys('Escape', '0', 'y', 'y', 'p', 'd', 'd', 'd', 'd')
  expect(input.value).toBe('/review one two')
  keys('u')
  expect(input.value).toBe('/review one two\nlast')
  keys('u')
  expect(editor.state.doc.child(1).firstChild?.attrs.path).toBe('/skills/review')
  expect(press('r', { ctrlKey: true })).toBe(true)
  expect(input.value).toBe('/review one two\nlast')
})

it('yanks and deletes inclusive ranges in either direction without splitting graphemes', () => {
  const { input, keys } = composer('a👩‍💻bc')
  keys('Escape', '$', 'v', 'h', 'h', 'y', '0', 'p')
  expect(input.value).toBe('a👩‍💻bc👩‍💻bc')
  keys('0', 'l', 'v', 'l', 'l', 'd')
  expect(input.value).toBe('a👩‍💻bc')
})

it('preserves paragraph boundaries across a multiline Visual delete, paste and undo', () => {
  const { input, keys } = composer('a1\n\nb2')
  keys('Escape', 'l', 'v', 'j', 'j', 'd')
  expect(input.value).toBe('a')
  keys('p')
  expect(input.value).toBe('a1\n\nb2')
  keys('u', 'd', 'd')
  expect(input.value).toBe('')
  keys('u')
  expect(input.value).toBe('a')
})

it('keeps word deletions inside a line and drops the register on external draft clear', () => {
  const { input, keys, mode } = composer('one two\nnext')
  keys('Escape', 'd', 'w')
  expect(input.value).toBe('two\nnext')
  keys('d', 'w')
  expect(input.value).toBe('\nnext')
  keys('p')
  expect(input.value).toBe('two\nnext')
  input.value = ''
  expect(mode()).toBe('INSERT')
  keys('Escape', 'p')
  expect(input.value).toBe('')
})

it('puts over a Visual range in either direction in one undo step', () => {
  const { input, keys, mode } = composer('abcd')
  keys('Escape', '0', 'v', 'y', 'l', 'l', 'v', 'p')
  expect(input.value).toBe('abad')
  expect(mode()).toBe('NORMAL')
  keys('u')
  expect(input.value).toBe('abcd')
  keys('0', 'v', 'y', '$', 'v', 'h', 'p')
  expect(input.value).toBe('aba')
  keys('u')
  expect(input.value).toBe('abcd')
})

it('distinguishes a Visual newline from a linewise blank register', () => {
  const { input, keys } = composer('one\n\nefgh')
  keys('Escape', '0', 'j', 'v')
  expect([input.selectionStart, input.selectionEnd]).toEqual([4, 5])
  keys('y', 'j', 'v', 'l', 'p')
  expect(input.value).toBe('one\n\n\ngh')
  expect(input.selectionStart).toBe(5)
  keys('u', 'k', 'y', 'y', 'j', 'v', 'l', 'p')
  expect(input.value).toBe('one\n\n\n\ngh')
})

it('keeps the newline replaced by a linewise Visual put in the character register', () => {
  const { input, keys } = composer('one\n\nefgh')
  keys('Escape', '0', 'y', 'y', 'j', 'v', 'p')
  expect(input.value).toBe('one\n\none\nefgh')
  keys('p')
  expect(input.value).toBe('one\n\no\nne\nefgh')
})

it('includes the blank line break at either end of a Visual motion without inventing one at EOF', () => {
  const { input, keys } = composer('one\n\nefgh\n')
  keys('Escape', '0', 'l', 'v', 'j', 'd')
  expect(input.value).toBe('oefgh\n')
  keys('u', 'j', 'v', 'k', 'd')
  expect(input.value).toBe('efgh\n')
  keys('j', 'v', 'd')
  expect(input.value).toBe('efgh\n')
})

it('splits the unselected ends around a linewise Visual put', () => {
  const { input, keys } = composer('one\nabcd')
  keys('Escape', '0', 'y', 'y', 'j', 'l', 'v', 'l', 'p')
  expect(input.value).toBe('one\na\none\nd')
  keys('u')
  expect(input.value).toBe('one\nabcd')
})

it('restores a Normal cursor instead of a Visual range across history', () => {
  const { input, keys, press, mode } = composer('abcdef')
  keys('Escape', '0', 'v', 'l', 'l', 'd', 'u')
  expect(mode()).toBe('NORMAL')
  expect([input.selectionStart, input.selectionEnd]).toEqual([0, 0])
  expect(press('r', { ctrlKey: true })).toBe(true)
  expect(input.value).toBe('def')
  expect([input.selectionStart, input.selectionEnd]).toEqual([0, 0])
  keys('u', 'i')
  input.insertText!('X')
  expect(input.value).toBe('Xabcdef')
})

it.each(['consumed', 'new text', 'new image', 'refused'])(
  'resets Vim only when the entire image-only draft is consumed (%s)',
  async (outcome) => {
    const { input, keys, mode } = composer('old')
    keys('Escape', '0', 'd', 'd')
    const image = { id: 'old', path: '/old.png' }
    openNativeChatEditDraft(scope, { text: input.value, images: [image] })
    onTestFinished(clearNativeChatComposerDraftsForTests)
    const hook = renderHook(() => {
      useNativeChatComposerMount(scope, input, () => false, false)
      return useNativeChatStructuredComposerSend({
        agent: 'codex',
        draftScopeKey: scope,
        imageAttachments: [image],
        structuredTransport: {
          capturePresentation: () => () => true,
          dispatchCommand: async () => ({ handled: false, accepted: false, error: null }),
          send: () => outcome !== 'refused',
          optionsSurface: {
            getSnapshot: () => [],
            setOption: async () => ({ snapshot: [] }),
            invokeAction: async () => ({ snapshot: [] }),
            subscribe: () => noop
          },
          optionSnapshot: [],
          onError: noop,
          runtime: 'local',
          sessionId: 'vim',
          runtimeEnvironmentId: null
        },
        isComposing: () => false,
        classifySend: () => 'chat',
        clearSkillOrigin: noop,
        setDraft: (text) => updateNativeChatComposerDraft(scope, { text }, 'immediate'),
        setCaret: noop
      })
    })
    onTestFinished(hook.unmount)
    const pending = hook.result.current('')
    if (outcome === 'new text') {
      input.value = 'next'
      updateNativeChatComposerDraft(scope, { text: 'next' }, 'immediate')
    } else if (outcome === 'new image') {
      updateNativeChatComposerDraft(
        scope,
        { images: [image, { id: 'new', path: '/new.png' }] },
        'immediate'
      )
    }
    expect(await pending).toBe(outcome !== 'refused')
    if (outcome === 'consumed') {
      expect(readNativeChatComposerDraft(scope).images).toEqual([])
      expect(mode()).toBe('INSERT')
      keys('Escape', 'p')
      expect(input.value).toBe('')
    } else {
      expect(mode()).toBe('NORMAL')
    }
  }
)
