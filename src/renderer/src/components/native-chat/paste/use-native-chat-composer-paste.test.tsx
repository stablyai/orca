// @vitest-environment happy-dom
import { Editor } from '@tiptap/react'
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { useAppStore } from '@/store'
import {
  readBrowserAttachmentFile,
  holdBrowserAttachmentFiles
} from '@/lib/files/drop/browser-attachment-files'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import type { NativeChatAttachmentOwner } from '@/store/native-chat/attachments/native-chat-attachment-owner'
import { useNativeChatComposerAttachments } from '../attachments/chips/use-native-chat-composer-attachments'
import { moveNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-move'
import {
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { getNativeChatStagedFilePaths } from '@/store/native-chat/drafts/native-chat-draft-attachment-staging'
import { clearNativeChatComposerDraftsForTests } from '@/store/native-chat/drafts/native-chat-draft-reset'
import { writeNativeChatDraftDocument } from '@/store/native-chat/drafts/native-chat-draft-views'
import {
  nativeChatPastedTextOperations,
  NATIVE_CHAT_PASTED_TEXT_TOKEN
} from '@/store/native-chat/drafts/native-chat-pasted-text-reference'
import {
  BOT_MENTION_NODE,
  FILE_REFERENCE_NODE,
  IMAGE_REFERENCE_NODE,
  openingPromptContent,
  SKILL_NODE
} from '@/store/native-chat/drafts/native-chat-prompt-document-text'
import { launchPromptFileStaging } from '../../agent/launch-prompt-attachments'
import { useNativeChatExternalAttachments } from '../attachments/intake/use-native-chat-external-attachments'
import type { NativeChatComposerInput } from '../composer/editor/native-chat-composer-input'
import { createNativeChatPromptInput } from '../composer/editor/native-chat-prompt-input-adapter'
import { promptText } from '../composer/editor/native-chat-prompt-document'
import { nativeChatPromptExtensions } from '../composer/editor/native-chat-prompt-extensions'
import { createPromptTextPositionTracking } from '../composer/editor/native-chat-prompt-text-position'
import { withSideChatPillsAsText } from '../composer/editor/native-chat-side-chat-node'
import { useNativeChatDraft } from '../drafts/use-native-chat-draft'
import { nativeChatPastedTextAdmission } from './native-chat-composer-pasted-text-references'
import { useNativeChatComposerPaste } from './use-native-chat-composer-paste'
import { useNativeChatPastedTextFile } from './use-native-chat-pasted-text-file'
import { structuredAgentSessionSendBody } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import { structuredAgentSessionBlocksTooLarge } from '#shared/rpc-contract/structured-agent-session/structured-agent-session-message-params'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'

vi.mock('@/store', async () => {
  const { create } = await import('zustand')
  return { useAppStore: create(() => ({})) }
})

afterEach(() => {
  cleanup()
  nativeChatPastedTextOperations.clear()
  clearNativeChatComposerDraftsForTests()
  useAppStore.setState({
    unifiedTabsByWorktree: {},
    runtimeStatusByEnvironmentId: new Map(),
    runtimeEnvironments: [],
    wslHostStatuses: {}
  })
  replaceRuntimeEnvironmentRevisions([])
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const noop = () => {}

function mountComposer(scope: string, owner: NativeChatAttachmentOwner, acceptsImages = true) {
  const setNotice = vi.fn()
  const setDraft = vi.fn()
  const textareaRef = { current: null }
  const hook = renderHook(
    ({ targetKey, disabled, attachmentOwner }) => {
      const attachments = useNativeChatComposerAttachments({
        attachmentScopeKey: scope,
        allowWithoutTarget: true,
        acceptsImages,
        imageReferences: true,
        caret: 0,
        disabled,
        isComposing: () => false,
        resolveTarget: () => null,
        textareaRef,
        setCaret: noop,
        setDraft,
        setNotice
      })
      const paste = useNativeChatComposerPaste({
        ...attachments,
        attachmentScopeKey: scope,
        acceptsImages,
        targetKey,
        disabled,
        caret: 0,
        resolveAttachmentOwner: () => attachmentOwner,
        attachCopiedFiles: noop,
        captureCopiedFiles: () => async () => {},
        insertTypedText: () => false,
        setCaret: noop,
        setNotice
      })
      return { ...attachments, ...paste }
    },
    { initialProps: { targetKey: 'pending', disabled: false, attachmentOwner: owner } }
  )
  return { ...hook, setNotice, setDraft }
}

async function pasteImage(composer: ReturnType<typeof mountComposer>) {
  const save = Promise.withResolvers<string>()
  const saveClipboardImageAsTempFile = vi.fn(
    (_args?: Parameters<typeof window.api.ui.saveClipboardImageAsTempFile>[0]) => save.promise
  )
  vi.stubGlobal('api', {
    ui: { saveClipboardImageAsTempFile },
    runtimeEnvironments: {
      call: async () => ({
        ok: true,
        result: { capabilities: ['agent-session.attachments.v1'], runtimeId: 'paired-runtime' }
      })
    },
    fs: {
      uploadPathsToAgentSessionAttachments: async ({ paths }: { paths: string[] }) => ({
        uploaded: paths.map((sourcePath) => ({
          sourcePath,
          path: '/paired/attachments/paste.png'
        })),
        skipped: [],
        failed: []
      })
    }
  })
  const clipboardData = new DataTransfer()
  clipboardData.items.add(new File(['image'], 'paste.png', { type: 'image/png' }))
  await act(async () => {
    composer.result.current.handlePaste(
      new ClipboardEvent('paste', { clipboardData, cancelable: true })
    )
  })
  expect(saveClipboardImageAsTempFile).toHaveBeenCalledTimes(1)
  return (path: string) => act(async () => save.resolve(path))
}

function publishPairedChat(sessionId: string) {
  replaceRuntimeEnvironmentRevisions([{ id: 'paired', createdAt: 1 }])
  useAppStore.setState({
    unifiedTabsByWorktree: {
      'paste-workspace': [
        {
          id: 'paste-tab',
          entityId: sessionId,
          groupId: 'paste-group',
          worktreeId: 'paste-workspace',
          executionHostId: 'runtime:paired',
          contentType: 'agent-session',
          label: 'Test chat',
          customLabel: null,
          color: null,
          sortOrder: 0,
          createdAt: 0
        }
      ]
    }
  })
}

function holdTestImage() {
  return holdBrowserAttachmentFiles([new File(['image'], 'paste.png', { type: 'image/png' })])[0]
}

it.each([false, true])(
  'refuses a saved path owned by a different paired session (disabled: %s)',
  async (disabled) => {
    const scope = 'agent-session:initial'
    const owner = {
      kind: 'runtime-session' as const,
      environmentId: 'paired',
      pairingRevision: 1,
      sessionId: 'initial'
    }
    publishPairedChat('initial')
    const composer = mountComposer(scope, owner)
    const notify = vi.spyOn(toast, 'error')
    const log = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const finish = await pasteImage(composer)
    composer.rerender({
      targetKey: 'replacement',
      disabled,
      attachmentOwner: { ...owner, sessionId: 'replacement' }
    })
    await finish('/paired/attachments/initial.png')

    expect(readNativeChatComposerDraft(scope)).toMatchObject({ text: '', images: [] })
    expect(composer.result.current.imageAttachments).toEqual([])
    expect(log.mock.calls).toEqual([['[native-chat] saved image paste dropped', 'owner-changed']])
    expect(notify.mock.calls).toEqual(disabled ? [['Image paste failed.']] : [])
    expect(composer.setNotice.mock.calls).toEqual(
      disabled ? [[null]] : [[null], ['Image paste failed.']]
    )
  }
)

it('refuses a saved path on a different host after a move and unmount', async () => {
  const source = 'agent-session:move-source'
  const destination = 'agent-session:move-destination'
  const composer = mountComposer(source, { kind: 'local' })
  const notify = vi.spyOn(toast, 'error')
  const log = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const finish = await pasteImage(composer)
  const path = holdTestImage()
  publishPairedChat('move-destination')
  act(() => moveNativeChatComposerDraft(source, destination))
  expect(readNativeChatComposerDraft(destination).text).not.toBe('')
  composer.unmount()
  await finish(path)

  expect(readNativeChatComposerDraft(destination)).toMatchObject({ text: '', images: [] })
  const remounted = mountComposer(destination, { kind: 'local' })
  expect(remounted.result.current.imageAttachments).toEqual([])
  expect(readBrowserAttachmentFile(path)).toBeNull()
  expect(log.mock.calls).toEqual([['[native-chat] saved image paste dropped', 'owner-changed']])
  expect(notify.mock.calls).toEqual([['Image paste failed.']])
  expect(composer.setNotice.mock.calls).toEqual([[null]])
})

it.each([
  { browser: true, inline: true, staged: [] },
  { browser: false, inline: false, staged: ['/client/pasted.txt'] }
])(
  'keeps the full text of a long paste into a paired launch (browser: $browser)',
  async ({ browser, inline, staged }) => {
    const scope = 'paired-launch-prompt'
    vi.stubGlobal('__ORCA_WEB_CLIENT__', browser)
    vi.stubGlobal('api', { ui: { savePastedTextAsFile: async () => '/client/pasted.txt' } })
    const editor: NativeChatComposerInput = Object.assign(document.createElement('textarea'), {
      stagePastedText: (text: string) => updateNativeChatComposerDraft(scope, { text }, 'immediate')
    })
    const textareaRef = { current: null }
    let inserted = ''
    const paste = renderHook(() => {
      const { attachResolvedPaths, pendingChips } = useNativeChatComposerAttachments({
        attachmentScopeKey: scope,
        allowWithoutTarget: true,
        acceptsImages: false,
        imageReferences: true,
        caret: 0,
        disabled: false,
        isComposing: () => false,
        resolveTarget: () => null,
        textareaRef,
        setCaret: noop,
        setDraft: noop,
        setNotice: noop
      })
      const { resolveAttachmentOwner } = useNativeChatExternalAttachments({
        terminalTabId: scope,
        draftScopeKey: scope,
        structuredWorktreeId: 'paired-workspace',
        structuredSession: {
          sessionId: scope,
          runtimeEnvironmentId: 'paired',
          ...launchPromptFileStaging('paired', scope)
        },
        disabled: false,
        attachResolvedPaths,
        pendingChips,
        setNotice: noop
      })
      return useNativeChatPastedTextFile({
        scopeKey: scope,
        scopeEditor: () => editor,
        resolveAttachmentOwner,
        insertTypedText: (text) => {
          inserted += text
          return true
        },
        setNotice: noop
      })
    })
    const text = `start ${'x'.repeat(33 * 1024)} end`
    await act(async () => {
      paste.result.current(text)
    })

    expect(inserted).toBe(inline ? text : '')
    expect(getNativeChatStagedFilePaths(scope)).toEqual(staged)
  }
)

function createDraftBackedPromptEditor(scope: string, initialContent: Record<string, unknown>) {
  const editor = new Editor({
    extensions: nativeChatPromptExtensions(),
    content: initialContent,
    onTransaction: ({ editor: current, transaction }) => {
      if (transaction.docChanged && !transaction.getMeta('preventUpdate')) {
        writeNativeChatDraftDocument(
          scope,
          promptText(current.state.doc),
          withSideChatPillsAsText(current.getJSON())
        )
      }
    }
  })
  writeNativeChatDraftDocument(
    scope,
    promptText(editor.state.doc),
    withSideChatPillsAsText(editor.getJSON())
  )
  const input = createNativeChatPromptInput({
    editor,
    scopeKey: scope,
    adopted: { current: undefined },
    applyPosition: noop,
    textPositions: createPromptTextPositionTracking()
  })
  return { editor, input }
}

it('recovers failed long paste inline amid out-of-order saves, rich nodes, edits, deletion and undo', async () => {
  const scope = 'agent-session:paste-recover'
  const otherScope = 'agent-session:paste-untouched'
  updateNativeChatComposerDraft(otherScope, { text: 'second scope draft' }, 'immediate')

  const saves: ReturnType<typeof Promise.withResolvers<string>>[] = []
  vi.stubGlobal('api', {
    ui: {
      savePastedTextAsFile: () => {
        const deferred = Promise.withResolvers<string>()
        saves.push(deferred)
        return deferred.promise
      }
    }
  })

  const { editor, input } = createDraftBackedPromptEditor(scope, {
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [
          { type: SKILL_NODE, attrs: { token: '/review', path: '/skills/review.md' } },
          { type: 'text', text: ' ' },
          { type: IMAGE_REFERENCE_NODE, attrs: { attachmentId: 'img-1' } },
          { type: 'text', text: ' ' },
          { type: BOT_MENTION_NODE, attrs: { id: 'b1', name: 'Scout' } },
          { type: 'text', text: ' before TARGET after' }
        ]
      }
    ]
  })
  try {
    const setNotice = vi.fn()
    const paste = renderHook(() =>
      useNativeChatPastedTextFile({
        scopeKey: scope,
        scopeEditor: () => input,
        resolveAttachmentOwner: () => ({ kind: 'local' }),
        insertTypedText: () => false,
        setNotice
      })
    )

    const initial = input.value
    const targetStart = initial.indexOf('TARGET')
    input.setSelectionRange(targetStart, targetStart + 'TARGET'.length)

    const literalMarker = '[Pasted text](orca-paste:literal) [Image #1] [Image #2] /review'
    const firstPaste = `  $& $$ $1 ${literalMarker}\n\n${'a'.repeat(33 * 1024)}  `
    const secondPaste = `second ${'b'.repeat(33 * 1024)}`

    act(() => {
      expect(paste.result.current(firstPaste)).toBe(true)
    })
    const token1 = input.value.match(NATIVE_CHAT_PASTED_TEXT_TOKEN)?.[0]
    expect(token1).toBeTruthy()
    // Edit both sides around paste 1, then stage a second long paste at the end.
    const posBeforeToken1 = input.value.indexOf(token1!)
    editor.commands.insertContentAt(editor.state.selection.from, ' [after1]')
    input.setSelectionRange(posBeforeToken1, posBeforeToken1)
    editor.commands.insertContentAt(editor.state.selection.from, '[before1] ')
    input.setSelectionRange(input.value.length, input.value.length)
    act(() => {
      expect(paste.result.current(secondPaste)).toBe(true)
    })
    expect(saves).toHaveLength(2)
    expect(nativeChatPastedTextAdmission(scope)).toBe('saving')

    const tokens = input.value.match(new RegExp(NATIVE_CHAT_PASTED_TEXT_TOKEN.source, 'g')) ?? []
    expect(tokens).toHaveLength(2)
    const token2 = tokens[1]

    // Place caret right before paste 1 so we verify selection stays before recovered text.
    const caretBeforeToken1 = input.value.indexOf(token1!)
    input.setSelectionRange(caretBeforeToken1, caretBeforeToken1)

    // Out-of-order completion: paste 2 succeeds first.
    await act(async () => {
      saves[1].resolve('/attachments/second.txt')
      await Promise.resolve()
    })
    expect(Object.values(readNativeChatComposerDraft(scope).pastedTextFiles ?? {})).toEqual([
      '/attachments/second.txt'
    ])
    expect(nativeChatPastedTextAdmission(scope)).toBe('saving')

    // Paste 1 fails: exact text replaces its atom inline once while preserving sibling nodes and caret.
    await act(async () => {
      saves[0].reject(new Error('EACCES: permission denied'))
      await Promise.resolve()
    })
    const recoveredDraft = readNativeChatComposerDraft(scope)
    expect(recoveredDraft.text).toContain(`[before1] ${firstPaste} [after1]`)
    expect(recoveredDraft.text).not.toContain(token1!)
    expect(recoveredDraft.text).toContain(token2)
    expect(recoveredDraft.text.indexOf(firstPaste)).toBe(
      recoveredDraft.text.lastIndexOf(firstPaste)
    )
    expect(setNotice).toHaveBeenCalledTimes(1)
    expect(nativeChatPastedTextAdmission(scope)).toBeNull()

    // Mounted adoption maps selection cleanly and preserves rich nodes without reparsing literal markers.
    input.value = recoveredDraft.text
    expect(input.value).toBe(recoveredDraft.text)
    expect(input.selectionStart).toBe(caretBeforeToken1)
    expect(input.selectionEnd).toBe(caretBeforeToken1)
    const nodeTypes: string[] = []
    editor.state.doc.descendants((node) => {
      if (node.isAtom && !node.isText) {
        nodeTypes.push(node.type.name)
      }
    })
    expect(nodeTypes).toEqual([
      SKILL_NODE,
      IMAGE_REFERENCE_NODE,
      BOT_MENTION_NODE,
      FILE_REFERENCE_NODE
    ])

    // Remounting from the stored draft preserves exact text and rich nodes without reparsing markers.
    const remounted = new Editor({
      extensions: nativeChatPromptExtensions(),
      content: openingPromptContent(recoveredDraft.document, recoveredDraft.text)
    })
    try {
      expect(promptText(remounted.state.doc)).toBe(recoveredDraft.text)
      const remountedAtoms: string[] = []
      remounted.state.doc.descendants((node) => {
        if (node.isAtom && !node.isText) {
          remountedAtoms.push(node.type.name)
        }
      })
      expect(remountedAtoms).toEqual([
        SKILL_NODE,
        IMAGE_REFERENCE_NODE,
        BOT_MENTION_NODE,
        FILE_REFERENCE_NODE
      ])
    } finally {
      remounted.destroy()
    }

    // Undo never resurrects the failed paste's unavailable token.
    let undoSteps = 0
    while (editor.commands.undo()) {
      undoSteps++
      expect(promptText(editor.state.doc)).not.toContain(token1!)
    }
    expect(undoSteps).toBeGreaterThan(0)

    // Deliberate deletion before failure must not restore text or show a notice.
    setNotice.mockClear()
    input.setSelectionRange(input.value.length, input.value.length)
    act(() => {
      expect(paste.result.current(`deleted ${'c'.repeat(33 * 1024)}`)).toBe(true)
    })
    const deletedToken = input.value.match(NATIVE_CHAT_PASTED_TEXT_TOKEN)?.[0]
    expect(deletedToken).toBeTruthy()
    editor.commands.deleteRange({
      from: editor.state.selection.from - 1,
      to: editor.state.selection.from
    })
    await act(async () => {
      saves[2].reject(new Error('disk full'))
      await Promise.resolve()
    })
    expect(readNativeChatComposerDraft(scope).text).not.toContain('deleted cccc')
    expect(setNotice).not.toHaveBeenCalled()
    expect(nativeChatPastedTextAdmission(scope)).toBeNull()
    expect(readNativeChatComposerDraft(otherScope).text).toBe('second scope draft')
  } finally {
    editor.destroy()
  }
})

it('handles IME composition, moved/unmounted notice gating, paired wake failure and oversized send rejection', async () => {
  const scope = 'agent-session:ime-and-move'
  const movedScope = 'agent-session:moved-dest'
  const saves: ReturnType<typeof Promise.withResolvers<string>>[] = []
  vi.stubGlobal('api', {
    ui: {
      savePastedTextAsFile: () => {
        const deferred = Promise.withResolvers<string>()
        saves.push(deferred)
        return deferred.promise
      }
    },
    runtimeEnvironments: {
      call: async () => ({ ok: false, error: 'host asleep' })
    }
  })

  // 1. IME composition: failure holds display mid-composition and replays over later IME edits.
  let composing = false
  let activeEditor: NativeChatComposerInput | null = Object.assign(
    document.createElement('textarea'),
    {
      stagePastedText: (token: string) => {
        const next = `${activeEditor?.value ?? ''}${token}`
        if (activeEditor) {
          activeEditor.value = next
        }
        updateNativeChatComposerDraft(scope, { text: next }, 'immediate')
      }
    }
  )
  const setNotice = vi.fn()
  const initialProps: { currentScope: string; owner: NativeChatAttachmentOwner } = {
    currentScope: scope,
    owner: { kind: 'local' }
  }
  const harness = renderHook(
    ({ currentScope, owner }: { currentScope: string; owner: NativeChatAttachmentOwner }) => {
      const draftState = useNativeChatDraft(currentScope, () => composing)
      const pasteText = useNativeChatPastedTextFile({
        scopeKey: currentScope,
        scopeEditor: () => activeEditor,
        resolveAttachmentOwner: () => owner,
        insertTypedText: () => false,
        setNotice
      })
      return { ...draftState, pasteText }
    },
    { initialProps }
  )

  const imePaste = `ime-body ${'d'.repeat(33 * 1024)}`
  act(() => {
    expect(harness.result.current.pasteText(imePaste)).toBe(true)
  })
  const imeToken = readNativeChatComposerDraft(scope).text
  composing = true
  await act(async () => {
    saves[0].reject(new Error('write failed'))
    await Promise.resolve()
  })
  // Mid-IME, visible draft stays on the pre-recovery value while store holds recovered text.
  expect(harness.result.current.draft).toBe(imeToken)
  expect(readNativeChatComposerDraft(scope).text).toBe(imePaste)
  act(() => {
    harness.result.current.setDraft(`${imeToken}漢`)
  })
  expect(readNativeChatComposerDraft(scope).text).toBe(`${imePaste}漢`)
  composing = false
  act(() => {
    harness.result.current.flushDraftAppends()
  })
  expect(harness.result.current.draft).toBe(`${imePaste}漢`)

  // 2. Moved draft & switched/unmounted scope: recover in destination without stale notice.
  setNotice.mockClear()
  if (activeEditor) {
    activeEditor.value = ''
  }
  updateNativeChatComposerDraft(scope, { text: '' }, 'immediate')
  const movedPaste = `moved ${'e'.repeat(33 * 1024)}`
  act(() => {
    expect(harness.result.current.pasteText(movedPaste)).toBe(true)
  })
  act(() => {
    moveNativeChatComposerDraft(scope, movedScope)
  })
  await act(async () => {
    saves[1].reject(new Error('network down'))
    await Promise.resolve()
  })
  expect(readNativeChatComposerDraft(movedScope).text).toBe(movedPaste)
  expect(readNativeChatComposerDraft(scope).text).toBe('')
  expect(setNotice).not.toHaveBeenCalled()

  // Switched/unmounted composer: text still recovers in originating draft with no leaked notice.
  if (activeEditor) {
    activeEditor.value = ''
  }
  const unmountedPaste = `unmounted ${'f'.repeat(33 * 1024)}`
  act(() => {
    expect(harness.result.current.pasteText(unmountedPaste)).toBe(true)
  })
  activeEditor = null
  await act(async () => {
    saves[2].reject(new Error('EIO'))
    await Promise.resolve()
  })
  expect(readNativeChatComposerDraft(scope).text).toBe(unmountedPaste)
  expect(setNotice).not.toHaveBeenCalled()

  // 3. Oversized (>256 KB) paste failure survives inline and hits existing oversize send guard.
  const oversizedScope = 'agent-session:oversized'
  activeEditor = Object.assign(document.createElement('textarea'), {
    stagePastedText: (token: string) =>
      updateNativeChatComposerDraft(oversizedScope, { text: token }, 'immediate')
  })
  harness.rerender({ currentScope: oversizedScope, owner: { kind: 'local' } })
  const hugePaste = 'g'.repeat(270 * 1024)
  act(() => {
    expect(harness.result.current.pasteText(hugePaste)).toBe(true)
  })
  await act(async () => {
    saves[3].reject(new Error('ENOSPC'))
    await Promise.resolve()
  })
  const hugeDraft = readNativeChatComposerDraft(oversizedScope)
  expect(hugeDraft.text).toBe(hugePaste)
  expect(
    structuredAgentSessionBlocksTooLarge(structuredAgentSessionSendBody(hugeDraft.text, []).blocks)
  ).toBe(true)
  expect(setNotice).toHaveBeenCalledTimes(1)

  // 4. Paired runtime-session wake failure and paired save rejection both recover pasted text inline.
  setNotice.mockClear()
  const pairedScope = 'agent-session:paired-wake-fail'
  publishPairedChat('paired-wake-fail')
  useAppStore.setState((state) => ({
    ...state,
    runtimeEnvironments: [
      publicRuntimeEnvironment({
        id: 'paired',
        orcadDeployment: { kind: 'wsl', distro: 'Ubuntu', localPort: 6768, remotePort: 6768 }
      })
    ],
    wslHostStatuses: {
      paired: { environmentId: 'paired', distro: 'Ubuntu', state: 'idle', detail: null }
    },
    runtimeStatusByEnvironmentId: new Map([
      [
        'paired',
        {
          checkedAt: 1,
          status: {
            runtimeId: 'paired-runtime',
            rendererGraphEpoch: 1,
            graphStatus: 'ready',
            authoritativeWindowId: 1,
            liveTabCount: 1,
            liveLeafCount: 1,
            capabilities: ['agent-session.attachments.v1']
          },
          snapshot: {
            environmentId: 'paired',
            sequence: 1,
            checkedAt: 1,
            verification: 'verified',
            transport: 'disconnected',
            pairingRevision: 1,
            status: null
          }
        }
      ]
    ])
  }))
  activeEditor = Object.assign(document.createElement('textarea'), {
    stagePastedText: (token: string) =>
      updateNativeChatComposerDraft(pairedScope, { text: token }, 'immediate')
  })
  harness.rerender({
    currentScope: pairedScope,
    owner: {
      kind: 'runtime-session',
      environmentId: 'paired',
      pairingRevision: 1,
      sessionId: 'paired-wake-fail'
    }
  })
  const pairedWakePaste = `paired-wake ${'h'.repeat(33 * 1024)}`
  await act(async () => {
    expect(harness.result.current.pasteText(pairedWakePaste)).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
  expect(readNativeChatComposerDraft(pairedScope).text).toBe(pairedWakePaste)
  expect(setNotice).toHaveBeenCalledTimes(1)

  // Paired host awake, but remote save rejects: still recovers inline.
  setNotice.mockClear()
  useAppStore.setState((state) => ({
    ...state,
    wslHostStatuses: {
      paired: { environmentId: 'paired', distro: 'Ubuntu', state: 'ready', detail: null }
    }
  }))
  updateNativeChatComposerDraft(pairedScope, { text: '' }, 'immediate')
  const pairedSavePaste = `paired-save ${'i'.repeat(33 * 1024)}`
  act(() => {
    expect(harness.result.current.pasteText(pairedSavePaste)).toBe(true)
  })
  await act(async () => {
    saves.at(-1)!.reject(new Error('remote upload failed'))
    await Promise.resolve()
  })
  expect(readNativeChatComposerDraft(pairedScope).text).toBe(pairedSavePaste)
  expect(setNotice).toHaveBeenCalledTimes(1)
})
