// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import { act, fireEvent, render, renderHook } from '@testing-library/react'
import { createElement, createRef } from 'react'
import { expect, it, onTestFinished, vi } from 'vitest'
import { useNativeChatComposerKeyDown } from './use-native-chat-composer-keydown'
import {
  readNativeChatReplyTarget,
  releaseNativeChatReplyScope,
  setNativeChatReplyTarget
} from '@/store/native-chat/replies/native-chat-reply-target'
import { useNativeChatStructuredComposerSend } from '../submit/use-native-chat-structured-composer-send'
import { useNativeChatPtyComposerSend } from '../submit/use-native-chat-pty-composer-send'
import { useNativeChatComposerMount } from '@/store/native-chat/mounted-composers/native-chat-composer-mount'
import { nativeChatComposerDraftWriteSettled } from '@/store/native-chat/drafts/native-chat-composer-draft-persistence'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests
} from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import {
  openNativeChatEditDraft,
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { clearNativeChatComposerDraftsForTests } from '@/store/native-chat/drafts/native-chat-draft-reset'
import { nativeChatPromptExtensions } from './native-chat-prompt-extensions'
import { promptTextContent } from '@/store/native-chat/drafts/native-chat-prompt-document-text'
import { createNativeChatPromptInput } from './native-chat-prompt-input-adapter'
import { createPromptTextPositionTracking } from './native-chat-prompt-text-position'
import type { ComposerVimMode } from './native-chat-composer-vim'
import type { NativeChatComposerInput } from './native-chat-composer-input'
import { useNativeChatPickerCommandDispatch } from '../pickers/use-native-chat-picker-command-dispatch'
import { nativeChatPastedTextToken } from '@/store/native-chat/drafts/native-chat-pasted-text-reference'
import { NativeChatPromptEditor } from './NativeChatPromptEditor'
import { removeImageReferences } from './native-chat-composer-image-references'
import { answerNativeChatLocalCommand } from '../../session/options/terminal/use-native-chat-local-command-answer'
import {
  getNativeChatStagedFilePaths,
  stageNativeChatDraftFile
} from '@/store/native-chat/drafts/native-chat-draft-attachment-staging'

vi.mock('../../session/terminal/send/native-chat-runtime-send', async (load) => ({
  ...(await load<object>()),
  sendNativeChatMessage: () => ({ outcome: Promise.resolve('submitted') })
}))

vi.mock('@/store/native-chat/attachments/native-chat-attachment-owner', async (load) => ({
  ...(await load<object>()),
  resolveNativeChatRuntimeSessionAttachmentOwner: () => ({
    kind: 'runtime-session',
    sessionId: 'vim-remote',
    environmentId: 'env-1',
    pairingRevision: 1
  })
}))

vi.mock('@/store/native-chat/attachments/native-chat-session-attachment-upload', async (load) => ({
  ...(await load<object>()),
  prepareNativeChatSessionAttachmentUpload: async () => ({
    ok: true,
    target: { environmentId: 'env-1', sessionId: 'vim-remote' }
  }),
  uploadNativeChatSessionAttachmentPaths: async ([sourcePath]: string[]) => ({
    uploaded: [{ sourcePath, path: '/host/uploads/vim-attachment.txt' }],
    skipped: [],
    failed: []
  })
}))

function composer(text: string, scopeKey?: string) {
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
    scopeKey,
    applyPosition: () => {},
    readMentionHost: () => undefined,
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

function mountedComposer(scopeKey: string) {
  const inputRef = createRef<NativeChatComposerInput>()
  const view = render(
    createElement(NativeChatPromptEditor, {
      scopeKey,
      inputRef,
      initialValue: '',
      disabled: false,
      placeholder: '',
      onChange: noop,
      onSelect: noop,
      onVimModeChange: noop
    })
  )
  onTestFinished(() => {
    view.unmount()
    clearNativeChatComposerDraftsForTests()
  })
  const input = inputRef.current!
  const keys = (...commands: string[]) =>
    act(() => {
      for (const key of commands) {
        expect(input.handleVimKey!(new KeyboardEvent('keydown', { key }))).toBe(true)
      }
    })
  return { input, keys }
}

it.each(['deleted file', 'sent file', 'sent then retyped file', 'deleted paste'] as const)(
  'restages the Vim register after a remote send (%s)',
  async (source) => {
    const remoteScope = 'agent-session:vim-remote'
    const path = '/tmp/vim-attachment.txt'
    const { input, keys } = mountedComposer(remoteScope)
    const pasteId = '00000000-0000-4000-8000-000000000001'
    act(() => {
      if (source === 'deleted paste') {
        input.stagePastedText!(nativeChatPastedTextToken(pasteId))
        updateNativeChatComposerDraft(
          remoteScope,
          { pastedTextFiles: { [pasteId]: path } },
          'immediate'
        )
        stageNativeChatDraftFile(remoteScope, path)
      } else {
        stageNativeChatDraftFile(remoteScope, path)
        input.insertFileReferences!([path], true)
      }
    })
    expect(getNativeChatStagedFilePaths(remoteScope)).toEqual([path])
    if (source === 'sent file' || source === 'sent then retyped file') {
      keys('Escape', 'y', 'y')
    } else {
      keys('Escape', 'd', 'd')
      expect(readNativeChatComposerDraft(remoteScope).text).toBe('')
      expect(getNativeChatStagedFilePaths(remoteScope)).toEqual([])
      keys('i')
      act(() => input.insertText!('send this'))
    }
    let settle: (() => void) | undefined
    let deliveredText = ''
    const hook = renderHook(() =>
      useNativeChatStructuredComposerSend({
        agent: 'codex',
        draftScopeKey: remoteScope,
        imageAttachments: [],
        structuredTransport: {
          capturePresentation: () => () => true,
          dispatchCommand: async () => ({ handled: false, accepted: false, error: null }),
          send: async (text, _attachments, intent) => {
            if (intent?.onSettled) {
              settle = () => intent.onSettled?.('recorded')
            }
            if (source === 'sent then retyped file') {
              const input = { text }
              deliveredText = ((await intent?.prepareAttachments?.(input, () => true)) ?? input)
                .text
            }
            return true
          },
          optionsSurface: {
            getSnapshot: () => [],
            setOption: async () => ({ snapshot: [] }),
            invokeAction: async () => ({ snapshot: [] }),
            subscribe: () => noop
          },
          optionSnapshot: [],
          onError: noop,
          runtime: 'remote',
          sessionId: 'vim-remote',
          runtimeEnvironmentId: 'env-1'
        },
        isComposing: () => false,
        classifySend: () => 'chat',
        clearSkillOrigin: noop,
        setDraft: (text) => {
          updateNativeChatComposerDraft(remoteScope, { text }, 'immediate')
          input.value = text
        },
        setCaret: noop
      })
    )
    onTestFinished(hook.unmount)
    await act(async () => expect(await hook.result.current(input.value)).toBe(true))
    if (source === 'sent file' || source === 'sent then retyped file') {
      expect(getNativeChatStagedFilePaths(remoteScope)).toEqual([path])
      act(() => settle!())
      expect(getNativeChatStagedFilePaths(remoteScope)).toEqual([])
    }
    if (source === 'sent then retyped file') {
      act(() => input.insertFileReferences!([path]))
      expect(getNativeChatStagedFilePaths(remoteScope)).toEqual([])
      act(() => {
        input.setSelectionRange(0, input.value.length)
        input.insertText!('next')
      })
    }
    keys('Escape', 'p')
    expect(getNativeChatStagedFilePaths(remoteScope)).toEqual([path])
    if (source === 'sent then retyped file') {
      await act(async () => expect(await hook.result.current(input.value)).toBe(true))
      expect(deliveredText).toContain('/host/uploads/vim-attachment.txt')
      expect(deliveredText).not.toContain('/tmp/vim-attachment.txt')
      act(() => settle!())
    }
    if (source === 'deleted paste') {
      expect(readNativeChatComposerDraft(remoteScope).pastedTextFiles).toEqual({ [pasteId]: path })
    }
  }
)

it('drops a removed image when putting a yanked line that still contains an attached image', () => {
  const { input, keys } = mountedComposer(scope)
  act(() => {
    updateNativeChatComposerDraft(
      scope,
      {
        images: [
          { id: 'removed', path: '/removed.png' },
          { id: 'kept', path: '/kept.png' }
        ]
      },
      'immediate'
    )
    input.captureInsertion!()!.image('removed')
    input.captureInsertion!()!.image('kept')
  })
  keys('Escape', 'y', 'y')
  act(() => {
    updateNativeChatComposerDraft(
      scope,
      { images: [{ id: 'kept', path: '/kept.png' }] },
      'immediate'
    )
    removeImageReferences(scope, input, 'removed')
  })
  keys('p')
  const document = JSON.stringify(readNativeChatComposerDraft(scope).document)
  expect(document).not.toContain('"attachmentId":"removed"')
  expect(document.match(/"attachmentId":"kept"/g)).toHaveLength(2)
})

it.each(['send', 'local typed', 'local picker', 'remote picker'] as const)(
  'keeps the register after PTY draft clear (%s)',
  (route) => {
    const local = route === 'local typed' || route === 'local picker'
    const picker = route === 'local picker' || route === 'remote picker'
    const ptyScope = 'pane:vim'
    const text = local ? '/context' : 'send'
    const { input, keys, mode } = composer(`keep\n${text}`, ptyScope)
    keys('Escape', '0', 'd', 'd')
    expect(input.value).toBe(text)
    if (picker) {
      keys('i')
    }
    let draft = input.value
    const hook = renderHook(() => {
      useNativeChatComposerMount(ptyScope, input, () => false, false)
      const routing: Parameters<typeof useNativeChatPtyComposerSend>[0] = {
        agent: local ? 'omp' : picker ? 'claude' : 'codex',
        draft,
        draftScopeKey: ptyScope,
        imageAttachments: [],
        disabled: false,
        isDispatchingSessionOption: false,
        launchDraftResolved: true,
        resolveTarget: () => ({ ptyId: 'pty-vim' }),
        classifySend: () => (local ? 'command' : 'chat'),
        answerCommandLocally: local
          ? (command, contextWindowTokens) =>
              answerNativeChatLocalCommand({
                agent: 'omp',
                command,
                messages: [],
                contextWindowTokens
              })
          : undefined,
        onCommandSent: noop,
        sessionOptionsSurface: null,
        terminalTabId: 'tab-vim',
        trackPendingSend: noop,
        setDraft: (value) => {
          draft = value
        },
        setCaret: noop,
        clearSkillOrigin: noop,
        clearImageAttachments: noop,
        setNotice: noop
      }
      const send = useNativeChatPtyComposerSend(routing)
      const pick = useNativeChatPickerCommandDispatch({ ...routing, setActiveSuggestion: noop })
      return { send, pick }
    })
    onTestFinished(hook.unmount)
    if (picker) {
      const name = local ? 'context' : 'compact'
      hook.result.current.pick({
        kind: 'command',
        id: `command:${name}`,
        name,
        token: `/${name}`,
        skillCollision: false
      })
    } else {
      expect(hook.result.current.send()).toBe(!local)
    }
    expect(draft).toBe('')
    input.value = draft
    expect(mode()).toBe('INSERT')
    keys('Escape', 'p')
    expect(input.value).toBe('keep')
  }
)

it('keeps a combining mark adjacent to a deleted inline pill', () => {
  const { input, keys } = composer('')
  input.insertFileReferences!(['/test.txt'])
  input.setSelectionRange(input.value.length - 1, input.value.length)
  input.insertText!('\u0301x')
  keys('Escape', '0', 'v', 'd')
  expect(input.value).toBe('\u0301x')
})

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

it.each([
  ['one', ['d', 'd'], 'one'],
  ['one', ['y', 'y'], 'one\none'],
  ['one\n\nlast', ['y', 'y', 'j'], 'one\n\none\nlast']
])('puts a line into the draft %j after %j', (draft, commands, expected) => {
  const { input, keys } = composer(draft)
  keys('Escape', ...commands, 'p')
  expect(input.value).toBe(expected)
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

it.each([
  { name: 'accepted', accepted: true, peer: 'unchanged' },
  { name: 'accepted after a peer starts a Vim command', accepted: true, peer: 'edited' },
  { name: 'accepted after a draft storage removal fails', accepted: true, refuseRemoval: true },
  { name: 'refused', accepted: false },
  { name: 'accepted with new text', accepted: true, newText: true },
  { name: 'refused with new text', accepted: false, newText: true },
  { name: 'accepted with a new image', accepted: true, newImage: true },
  { name: 'refused with original text', accepted: false, text: 'old' },
  { name: 'accepted with original text', accepted: true, text: 'old' },
  { name: 'accepted before editor sync', accepted: true, text: 'old', deferEditorSync: true },
  {
    name: 'command accepted after entering Normal',
    accepted: true,
    text: '/compact',
    vimKey: 'Escape'
  },
  { name: 'command accepted with a pending delete', accepted: true, text: '/compact', vimKey: 'd' },
  {
    name: 'command accepted before editor sync with a pending delete',
    accepted: true,
    text: '/compact',
    vimKey: 'd',
    deferEditorSync: true
  }
])(
  'settles a pending structured send and preserves unrelated Vim state ($name)',
  async ({
    accepted,
    newText,
    newImage,
    refuseRemoval,
    text = '',
    vimKey,
    deferEditorSync,
    peer
  }) => {
    const { input, keys, mode, press } = composer(text || 'old', scope)
    const sibling = peer ? composer('other', scope) : undefined
    sibling?.keys('Escape', 'd', 'd')
    keys('Escape', '0', ...(text ? ['y', 'y'] : ['d', 'd']))
    if (vimKey === 'Escape') {
      keys('i')
    }
    const image = { id: 'old', path: '/old.png' }
    const images = text ? [] : [image]
    const admission = Promise.withResolvers<boolean>()
    const started = Promise.withResolvers<void>()
    const removal = Promise.withResolvers<void>()
    if (refuseRemoval) {
      const storage = createMemoryNativeChatComposerDraftStorage()
      setNativeChatComposerDraftStorageForTests({ ...storage, remove: () => removal.promise })
    }
    openNativeChatEditDraft(scope, { text: input.value, images })
    onTestFinished(clearNativeChatComposerDraftsForTests)
    const hook = renderHook(() => {
      useNativeChatComposerMount(scope, input, () => false, false)
      useNativeChatComposerMount(scope, sibling?.input ?? null, () => false, false)
      return useNativeChatStructuredComposerSend({
        agent: 'codex',
        draftScopeKey: scope,
        imageAttachments: images,
        structuredTransport: {
          capturePresentation: () => () => true,
          dispatchCommand: async (_, onPending) => {
            if (!vimKey) {
              return { handled: false, accepted: false, error: null }
            }
            onPending?.()
            started.resolve()
            return { handled: true, accepted: await admission.promise, error: null }
          },
          send: () => {
            started.resolve()
            return admission.promise
          },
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
        setDraft: (text) => {
          updateNativeChatComposerDraft(scope, { text }, 'immediate')
          if (!deferEditorSync && input.value !== text) {
            input.value = text
          }
        },
        setCaret: noop
      })
    })
    onTestFinished(hook.unmount)
    const pending = hook.result.current(text)
    await started.promise
    expect(readNativeChatComposerDraft(scope)).toMatchObject({ text: '', images: [] })
    expect(mode()).toBe(vimKey === 'Escape' ? 'INSERT' : 'NORMAL')
    if (vimKey) {
      keys(vimKey)
      expect(input.value).toBe(deferEditorSync ? text : '')
    }
    if (peer === 'edited') {
      sibling?.keys('d')
    }

    if (refuseRemoval) {
      const settled = nativeChatComposerDraftWriteSettled(scope)
      removal.reject(new DOMException('refused', 'QuotaExceededError'))
      expect(await settled).toBe(false)
    }

    const nextImage = { id: 'new', path: '/new.png' }
    if (newText) {
      input.value = 'next'
      updateNativeChatComposerDraft(scope, { text: 'next' }, 'immediate')
      keys('y', 'y')
    }
    if (newImage) {
      updateNativeChatComposerDraft(scope, { images: [nextImage] }, 'immediate')
    }
    admission.resolve(accepted)
    expect(await pending).toBe(accepted)
    expect(readNativeChatComposerDraft(scope)).toMatchObject({
      text: newText ? 'next' : accepted ? '' : text,
      images: newImage ? [nextImage] : accepted ? [] : images
    })
    if (sibling) {
      expect(sibling.mode()).toBe(peer === 'edited' ? 'NORMAL' : 'INSERT')
      sibling.keys('Escape', 'p')
      expect(sibling.input.value).toBe('other')
    }

    if (deferEditorSync) {
      input.value = readNativeChatComposerDraft(scope).text
    }
    if (vimKey) {
      expect(mode()).toBe('NORMAL')
      expect(press('Escape')).toBe(vimKey === 'd')
      keys('p')
      expect(input.value).toBe(text)
    } else if (accepted && !newText && !newImage) {
      expect(mode()).toBe('INSERT')
      keys('Escape', 'p')
      expect(input.value).toBe('old')
    } else {
      expect(mode()).toBe('NORMAL')
      if (text) {
        input.value = readNativeChatComposerDraft(scope).text
      }
      keys('p')
      expect(input.value).toBe(newText ? 'next\nnext' : text ? 'old\nold' : 'old')
    }
  }
)
