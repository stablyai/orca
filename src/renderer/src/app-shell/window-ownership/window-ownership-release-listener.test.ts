import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { workspaceIdentityOf } from '../../../../shared/window-ownership/window-claims'
import type { PureClientDesktopOverlayPatch } from '../../../../shared/workspace-session/pure-client-desktop-overlay'
import type {
  OwnershipReleaseRequest,
  OwnershipReleaseResponse
} from '../../../../shared/window-ownership/window-ownership-contracts'

vi.mock('@/store/index', () => ({
  useAppStore: {
    getState: () => ({
      openFiles: ['edit', 'markdown-preview'].map((mode) => ({
        id: mode,
        mode,
        filePath: '/w1/a.md',
        worktreeId: 'repo::/w1'
      })),
      tabsByWorktree: {
        'repo::/w1': [{ id: 'tab-1', ptyId: 'pty-1' }]
      },
      unifiedTabsByWorktree: {
        'repo::/w1': ['edit', 'markdown-preview'].map((mode) => ({ id: mode, entityId: mode }))
      },
      terminalLayoutsByTabId: {}
    })
  }
}))

vi.mock('@/store/slices/editor/buffers/editor-pending-flush', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  flushClosingEditorBuffers: vi.fn(),
  flushEditorFrames: vi.fn(async () => true),
  hasEditorFrameFlush: vi.fn(() => false)
}))

vi.mock('@/lib/simulator/tabs/simulator-pane-shutdown-timers', () => ({
  cancelPendingSimulatorPaneShutdown: vi.fn()
}))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeRpcClientWithLayoutApply(await importOriginal())
)
vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeLayoutClientWithTestFrames(await importOriginal())
)

import {
  installNativeChatDraftRecord,
  nextSavedAt
} from '@/store/native-chat/drafts/native-chat-composer-draft-memory'
import { persistNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-persistence'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests
} from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import { clearNativeChatComposerDraftsForTests } from '@/store/native-chat/drafts/native-chat-draft-reset'
import { captureOwnershipHeldInput } from '@/runtime/window-ownership/pty-ownership-release-hold'
import { isFileGivenAway } from '@/runtime/window-ownership/files-given-away'
import { installWindowOwnershipReleaseListener } from './window-ownership-release-listener'
import { createPureClientFreezeController } from '@/runtime/workspace-layout/server/pure-client-freeze-controller'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import { buildWorkspaceSessionPayload } from '@/lib/workspace/persistence/workspace-session'
import { useAppStore } from '@/store/index'
import { drawTabsFromMain } from '@/store/slices/tabs/tabs-drawn-from-main.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'

describe('window ownership release listener draft flush budget', () => {
  let onReleaseHandler: ((request: OwnershipReleaseRequest) => void) | null = null
  let onReleaseAbortedHandler: ((payload: { transferId: string }) => void) | null = null
  let replies: OwnershipReleaseResponse[] = []
  let replayedWrites: { ptyId: string; data: string }[] = []
  let dispose: (() => void) | null = null

  beforeEach(() => {
    vi.useFakeTimers()
    onReleaseHandler = null
    onReleaseAbortedHandler = null
    replies = []
    replayedWrites = []
    vi.stubGlobal('window', {
      api: {
        ownership: {
          onRelease: (cb: (request: OwnershipReleaseRequest) => void) => {
            onReleaseHandler = cb
            return () => {
              onReleaseHandler = null
            }
          },
          onReleaseAborted: (cb: (payload: { transferId: string }) => void) => {
            onReleaseAbortedHandler = cb
            return () => {
              onReleaseAbortedHandler = null
            }
          },
          onMoved: () => () => {},
          replyReleased: (response: OwnershipReleaseResponse) => {
            replies.push(response)
          }
        },
        pty: {
          write: (ptyId: string, data: string) => {
            replayedWrites.push({ ptyId, data })
          }
        }
      }
    })
    clearNativeChatComposerDraftsForTests()
    setNativeChatComposerDraftStorageForTests(createMemoryNativeChatComposerDraftStorage())
  })

  afterEach(() => {
    dispose?.()
    dispose = null
    clearNativeChatComposerDraftsForTests()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('marks flushIncomplete when draft flush exceeds the budget while still delivering held input', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      let resolveFlush!: () => void
      dispose = installWindowOwnershipReleaseListener({
        flushPendingSessionWrite: () =>
          new Promise<void>((resolve) => {
            resolveFlush = resolve
          }),
        flushBudgetMs: 100
      })

      onReleaseHandler?.({
        transferId: 'tx-slow',
        workspaces: [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'repo::/w1')]
      })
      expect(captureOwnershipHeldInput('pty-1', 'typed-while-flushing', 'driving')).toBe(true)

      await vi.advanceTimersByTimeAsync(100)

      expect(replies).toEqual([
        {
          transferId: 'tx-slow',
          heldInput: { 'pty-1': [{ data: 'typed-while-flushing', inputKind: 'driving' }] },
          flushIncomplete: true
        }
      ])

      // Clean up the hold when main aborts the transfer.
      onReleaseAbortedHandler?.({ transferId: 'tx-slow' })
      resolveFlush()
    } finally {
      warnSpy.mockRestore()
    }
  })

  it.each([
    ['edit', true],
    ['markdown-preview', false]
  ])('counts the text as handed over when its %s tab moves: %s', (tabId, givenAway) => {
    dispose = installWindowOwnershipReleaseListener({ flushPendingSessionWrite: async () => {} })
    const workspace = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'repo::/w1')
    onReleaseHandler?.({ transferId: 'tx-tab', workspaces: [workspace], tabIds: [tabId] })
    expect(isFileGivenAway(workspace, '/w1/a.md')).toBe(givenAway)
    onReleaseAbortedHandler?.({ transferId: 'tx-tab' })
    expect(isFileGivenAway(workspace, '/w1/a.md')).toBe(false)
  })

  it("sends a paired server's just typed text to main before it lets the tab go", async () => {
    const sent: string[] = []
    vi.stubGlobal('window', {
      api: {
        ownership: {
          ...window.api.ownership,
          replyReleased: () => sent.push('released')
        },
        session: {
          savePureClientDesktopOverlay: async (
            _environmentId: string,
            { draftsSet }: PureClientDesktopOverlayPatch
          ) =>
            void sent.push(...Object.values(draftsSet ?? {}).map((f) => f.dirtyDraftContent ?? ''))
        }
      }
    })
    const store = createTestStore()
    const typeText = (content: string): void => {
      store.setState({
        openFiles: [
          {
            id: 'file-1',
            filePath: '/w1/a.txt',
            relativePath: 'a.txt',
            worktreeId: 'repo::/w1',
            language: 'plaintext',
            mode: 'edit',
            isDirty: true,
            runtimeEnvironmentId: 'env-1'
          }
        ],
        editorDrafts: { 'file-1': content }
      })
      controller.onStoreChange(store.getState(), true)
    }
    const controller = createPureClientFreezeController('env-1', store.getState)
    controller.settle(true, false)
    dispose = installWindowOwnershipReleaseListener({ flushPendingSessionWrite: async () => {} })
    // Past the time after another test's release, when typing goes out at once.
    await vi.advanceTimersByTimeAsync(20_000)
    typeText('typed')
    expect(sent).toEqual([])

    onReleaseHandler?.({
      transferId: 'tx-typed',
      workspaces: [workspaceIdentityOf('runtime:env-1', 'repo::/w1')],
      tabIds: ['tab-file-1']
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(sent).toEqual(['typed', 'released'])
    controller.close(true)
  })

  it('saves the unsaved text of a moving diff, and opens nothing for a clean one', async () => {
    vi.useRealTimers()
    const store = createTestStore()
    const diff = (name: string, isDirty: boolean) => ({
      id: `diff:${name}`,
      filePath: `/w1/${name}`,
      relativePath: name,
      worktreeId: 'repo::/w1',
      language: 'plaintext',
      mode: 'diff' as const,
      diffSource: 'unstaged' as const,
      isDirty,
      lastKnownDiskSignature: `disk-${name}`
    })
    store.setState({
      worktreesByRepo: {
        repo: [makeWorktree({ id: 'repo::/w1', repoId: 'repo', path: '/w1', hostId: 'local' })]
      },
      openFiles: [diff('typed.txt', true), diff('clean.txt', false)],
      editorDrafts: { 'diff:typed.txt': 'typed in the diff' }
    })
    const getState = vi.spyOn(useAppStore, 'getState').mockImplementation(store.getState)
    const main = await drawTabsFromMain(store)
    let saved: unknown
    dispose = installWindowOwnershipReleaseListener({
      flushPendingSessionWrite: async () => {
        saved = buildWorkspaceSessionPayload(store.getState()).openFilesByWorktree
      }
    })
    onReleaseHandler?.({
      transferId: 'tx-diff',
      workspaces: [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'repo::/w1')]
    })
    await vi.waitFor(() => expect(replies).toEqual([{ transferId: 'tx-diff', heldInput: {} }]))
    main.close()
    getState.mockRestore()

    expect(saved).toEqual({
      'repo::/w1': [
        expect.objectContaining({
          filePath: '/w1/typed.txt',
          dirtyDraftContent: 'typed in the diff',
          lastKnownDiskSignature: 'disk-typed.txt'
        })
      ]
    })
  })

  it('refuses the move when the edit tab of a typed-in diff only previews its CSV', async () => {
    vi.useRealTimers()
    const store = createTestStore()
    const file = {
      filePath: '/w1/big.csv',
      relativePath: 'big.csv',
      worktreeId: 'repo::/w1',
      language: 'plaintext'
    }
    store.setState({
      worktreesByRepo: {
        repo: [makeWorktree({ id: 'repo::/w1', repoId: 'repo', path: '/w1', hostId: 'local' })]
      },
      openFiles: [
        { ...file, id: 'diff:big.csv', mode: 'diff', diffSource: 'unstaged', isDirty: true },
        { ...file, id: '/w1/big.csv', mode: 'edit', isDirty: false, csvPreviewOnly: true }
      ],
      editorDrafts: { 'diff:big.csv': 'typed in the diff' }
    })
    const getState = vi.spyOn(useAppStore, 'getState').mockImplementation(store.getState)
    const main = await drawTabsFromMain(store)
    dispose = installWindowOwnershipReleaseListener({ flushPendingSessionWrite: async () => {} })
    onReleaseHandler?.({
      transferId: 'tx-csv',
      workspaces: [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'repo::/w1')]
    })
    await vi.waitFor(() =>
      expect(replies).toEqual([{ transferId: 'tx-csv', heldInput: {}, flushIncomplete: true }])
    )
    main.close()
    getState.mockRestore()

    expect(store.getState().editorDrafts).toEqual({ 'diff:big.csv': 'typed in the diff' })
  })

  it('marks flushIncomplete when a chat draft write is refused by storage', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const storage = createMemoryNativeChatComposerDraftStorage()
      storage.refuseWrites = true
      setNativeChatComposerDraftStorageForTests(storage)

      installNativeChatDraftRecord('scope-refused', {
        text: 'do not lose this unsaved prompt',
        images: [],
        savedAt: nextSavedAt()
      })
      persistNativeChatComposerDraft('scope-refused', 'deferred')

      dispose = installWindowOwnershipReleaseListener({
        flushPendingSessionWrite: async () => {},
        flushBudgetMs: 100
      })

      onReleaseHandler?.({
        transferId: 'tx-refused-draft',
        workspaces: [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'repo::/w1')]
      })
      await vi.advanceTimersByTimeAsync(0)

      expect(replies).toEqual([
        {
          transferId: 'tx-refused-draft',
          heldInput: {},
          flushIncomplete: true
        }
      ])
    } finally {
      warnSpy.mockRestore()
    }
  })
})
