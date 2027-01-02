// @vitest-environment happy-dom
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
import { launchPromptFileStaging } from '../../agent/launch-prompt/launch-prompt-attachments'
import { useNativeChatExternalAttachments } from '../attachments/intake/use-native-chat-external-attachments'
import type { NativeChatComposerInput } from '../composer/editor/native-chat-composer-input'
import { useNativeChatComposerPaste } from './use-native-chat-composer-paste'
import { useNativeChatPastedTextFile } from './use-native-chat-pasted-text-file'

vi.mock('@/store', async () => {
  const { create } = await import('zustand')
  return { useAppStore: create(() => ({})) }
})

afterEach(() => {
  cleanup()
  clearNativeChatComposerDraftsForTests()
  useAppStore.setState({ unifiedTabsByWorktree: {}, runtimeStatusByEnvironmentId: new Map() })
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
          ...launchPromptFileStaging('paired', scope, 'paired-workspace')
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

it('collapses 12-line pastes into cards while keeping short pastes inline and 32 KiB+ pastes file-backed', async () => {
  const scope = 'agent-session:collapsed-card-routing'
  vi.stubGlobal('api', { ui: { savePastedTextAsFile: async () => '/client/pasted.txt' } })
  const collapsed: string[] = []
  const stagedTokens: string[] = []
  const inlineText: string[] = []
  const textarea = document.createElement('textarea')
  textarea.value = 'Summary:\n'
  textarea.setSelectionRange(9, 9)
  const editor: NativeChatComposerInput = Object.assign(textarea, {
    stagePastedText: (token: string) => {
      stagedTokens.push(token)
    },
    insertCollapsedPaste: (text: string) => {
      collapsed.push(text)
    }
  })
  const paste = renderHook(() =>
    useNativeChatPastedTextFile({
      scopeKey: scope,
      scopeEditor: () => editor,
      resolveAttachmentOwner: () => ({ kind: 'local', stagingScope: scope }),
      insertTypedText: (text) => {
        inlineText.push(text)
        return true
      },
      setNotice: noop
    })
  )

  const shortPaste = Array.from({ length: 11 }, (_, i) => `line ${i + 1}`).join('\n')
  const mediumPaste = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`).join('\r\n')
  const largePaste = 'z'.repeat(33 * 1024)

  await act(async () => {
    paste.result.current(shortPaste)
    paste.result.current(mediumPaste)
    paste.result.current(largePaste)
  })

  expect(inlineText).toEqual([shortPaste])
  expect(collapsed).toEqual([mediumPaste.replaceAll('\r\n', '\n')])
  expect(stagedTokens).toHaveLength(1)
})
