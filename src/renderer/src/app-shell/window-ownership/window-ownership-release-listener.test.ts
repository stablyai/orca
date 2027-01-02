import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { workspaceIdentityOf } from '../../../../shared/window-ownership/window-claims'
import type { PureClientDesktopOverlayPatch } from '../../../../shared/workspace-session/pure-client-desktop-overlay'
import type {
  OwnershipMovedNotice,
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
import {
  claimCombinedDiffView,
  clearCombinedDiffViewMemory,
  rememberCombinedDiffView,
  unsavedCombinedDiffSections
} from '@/components/editor/combined-diff/remember-view/combined-diff-view-cache'
import type { DiffSection } from '@/components/editor/diff/sections/diff-section-types'
import { setPureClientPartitionFrozen } from '@/runtime/web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { installPureClientOverlaySavers } from '@/runtime/workspace-layout/server/pure-client-freeze-controller'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import { buildWorkspaceSessionPayload } from '@/lib/workspace/persistence/workspace-session'
import { getOpenFileExecutionHostId } from '@/lib/workspace/ownership/unified-tab-host-ownership'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import { drawTabsFromMain } from '@/store/slices/tabs/tabs-drawn-from-main.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'

describe('window ownership release listener draft flush budget', () => {
  let onReleaseHandler: ((request: OwnershipReleaseRequest) => void) | null = null
  let onReleaseAbortedHandler: ((payload: { transferId: string }) => void) | null = null
  let onMovedHandler: ((notice: OwnershipMovedNotice) => void) | null = null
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
          onMoved: (cb: (notice: OwnershipMovedNotice) => void) => {
            onMovedHandler = cb
            return () => {
              onMovedHandler = null
            }
          },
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
          ) => {
            sent.push(...Object.values(draftsSet ?? {}).map((f) => f.dirtyDraftContent ?? ''))
            return true
          }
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
    }
    const stop = installPureClientOverlaySavers(store)
    setPureClientPartitionFrozen('env-1', true)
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
    stop()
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

  const typedDiff = (worktreeId: string) => ({
    id: 'diff',
    filePath: '/w1/a.txt',
    relativePath: 'a.txt',
    worktreeId,
    language: 'plaintext',
    mode: 'diff' as const,
    diffSource: 'unstaged' as const,
    isDirty: true
  })
  const releaseWithDiff = async (
    state: Partial<AppState>,
    request: OwnershipReleaseRequest,
    whileReleasing?: () => void
  ) => {
    vi.useRealTimers()
    const store = createTestStore()
    store.setState({ editorDrafts: { diff: 'typed in the diff' }, ...state })
    const getState = vi.spyOn(useAppStore, 'getState').mockImplementation(store.getState)
    const main = await drawTabsFromMain(store)
    if (state.unifiedTabsByWorktree) {
      // The saved session main loads here has no diff tabs.
      store.setState({ unifiedTabsByWorktree: state.unifiedTabsByWorktree })
    }
    dispose = installWindowOwnershipReleaseListener({ flushPendingSessionWrite: async () => {} })
    onReleaseHandler?.(request)
    whileReleasing?.()
    await vi.waitFor(() => expect(replies).toHaveLength(1))
    await main.settle()
    return { store, close: () => (main.close(), getState.mockRestore()) }
  }
  const dirtyTexts = (state: AppState) =>
    state.openFiles
      .filter((file) => file.isDirty)
      .map((file) => [
        file.mode,
        file.worktreeId,
        getOpenFileExecutionHostId(file),
        state.editorDrafts[file.id]
      ])

  it.each<[ExecutionHostId, string]>([
    ['ssh:box', 'edit'],
    [LOCAL_EXECUTION_HOST_ID, 'diff']
  ])(
    'moving the %s copy leaves the text of an SSH diff on its host, in the %s tab',
    async (hostId, mode) => {
      const row = { id: 'repo::/w1', repoId: 'repo', path: '/w1' }
      const { store, close } = await releaseWithDiff(
        {
          worktreesByRepo: {
            repo: [
              makeWorktree({ ...row, hostId: 'local' }),
              makeWorktree({ ...row, hostId: 'ssh:box' })
            ]
          },
          activeWorktreeId: 'repo::/w1',
          activeWorkspaceExecutionHostId: 'local',
          openFiles: [
            { ...typedDiff('repo::/w1'), id: '/w1/a.txt', mode: 'edit', isDirty: false },
            { ...typedDiff('repo::/w1'), externalSshTargetId: 'box' }
          ]
        },
        { transferId: 'tx-twin', workspaces: [workspaceIdentityOf(hostId, 'repo::/w1')] }
      )
      expect(replies).toEqual([{ transferId: 'tx-twin', heldInput: {} }])
      expect(dirtyTexts(store.getState())).toEqual([
        [mode, 'repo::/w1', 'ssh:box', 'typed in the diff']
      ])
      close()
    }
  )

  it.each([
    ['folder:f1', 'edit'],
    ['repo::/w1', 'diff']
  ])('moving %s leaves the text of a diff shown in the folder in its %s tab', async (key, mode) => {
    const { store, close } = await releaseWithDiff(
      {
        worktreesByRepo: {
          repo: [makeWorktree({ id: 'repo::/w1', repoId: 'repo', path: '/w1', hostId: 'local' })]
        },
        openFiles: [typedDiff('repo::/w1')],
        unifiedTabsByWorktree: {
          'folder:f1': [
            {
              id: 'tab-diff',
              entityId: 'diff',
              groupId: 'g1',
              worktreeId: 'folder:f1',
              contentType: 'diff',
              label: 'a.txt',
              customLabel: null,
              color: null,
              sortOrder: 0,
              createdAt: 0
            }
          ]
        }
      },
      {
        transferId: 'tx-folder',
        workspaces: [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, key)]
      }
    )
    expect(replies).toEqual([{ transferId: 'tx-folder', heldInput: {} }])
    expect(dirtyTexts(store.getState())).toEqual([
      [mode, 'repo::/w1', 'local', 'typed in the diff']
    ])
    if (mode === 'edit') {
      expect(
        buildWorkspaceSessionPayload(store.getState()).openFilesByWorktree?.['repo::/w1']
      ).toEqual([expect.objectContaining({ dirtyDraftContent: 'typed in the diff' })])
    }
    close()
  })

  it.each(['after', 'before'])(
    'gives a diff its text back when the move is refused %s the handover ends',
    async (when) => {
      const abort = () => onReleaseAbortedHandler?.({ transferId: 'tx-abort' })
      const { store, close } = await releaseWithDiff(
        {
          worktreesByRepo: {
            repo: [makeWorktree({ id: 'repo::/w1', repoId: 'repo', path: '/w1', hostId: 'local' })]
          },
          openFiles: [typedDiff('repo::/w1')]
        },
        {
          transferId: 'tx-abort',
          workspaces: [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'repo::/w1')]
        },
        when === 'before' ? abort : undefined
      )
      if (when === 'after') {
        expect(dirtyTexts(store.getState())[0]?.[0]).toBe('edit')
        // Another host's copy of the workspace moves meanwhile.
        onMovedHandler?.({
          workspaces: [workspaceIdentityOf('ssh:box', 'repo::/w1')],
          fromWindowKey: 'main',
          toWindowKey: 'w2',
          reason: 'claim'
        })
        abort()
      }
      expect(dirtyTexts(store.getState())).toEqual([
        ['diff', 'repo::/w1', 'local', 'typed in the diff']
      ])
      expect(store.getState().editorDrafts).toEqual({ diff: 'typed in the diff' })
      close()
    }
  )

  it.each([
    ['leaves', ['edit: a.txt']],
    ['stays after a refused move', ['View all: a.txt']],
    ['gets text in another file meanwhile', ['edit: a.txt', 'View all: b.txt']]
  ])('keeps text typed in View all when its tab %s', async (what, places) => {
    const typedSection = (path: string): DiffSection => ({
      key: `unstaged:${path}`,
      path,
      status: 'modified',
      area: 'unstaged',
      originalContent: '',
      modifiedContent: path,
      collapsed: false,
      loading: false,
      dirty: true,
      diffResult: null,
      largeDiffRenderLimit: null
    })
    const showViewAll = (sections: DiffSection[]): void =>
      rememberCombinedDiffView(lease, {
        view: {
          entrySignature: '',
          gitStatusSignature: '',
          sectionHeights: {},
          loadedIndices: [],
          sections
        }
      })
    const lease = claimCombinedDiffView('view', 'repo::/w1', {
      contentKey: 'all',
      scopeId: 'tab-all',
      isScopeOpen: () => true
    })
    showViewAll([typedSection('a.txt')])
    const { store, close } = await releaseWithDiff(
      {
        worktreesByRepo: {
          repo: [makeWorktree({ id: 'repo::/w1', repoId: 'repo', path: '/w1', hostId: 'local' })]
        },
        openFiles: [
          {
            ...typedDiff('repo::/w1'),
            id: 'all',
            filePath: '/w1',
            diffSource: 'combined-uncommitted',
            isDirty: false
          }
        ],
        unifiedTabsByWorktree: {
          'repo::/w1': [
            {
              id: 'tab-all',
              entityId: 'all',
              groupId: 'g1',
              worktreeId: 'repo::/w1',
              contentType: 'diff',
              label: 'Changes',
              customLabel: null,
              color: null,
              sortOrder: 0,
              createdAt: 0
            }
          ]
        }
      },
      {
        transferId: 'tx-all',
        workspaces: [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'repo::/w1')],
        tabIds: ['tab-all']
      },
      () => {
        if (what === 'gets text in another file meanwhile') {
          showViewAll([typedSection('a.txt'), typedSection('b.txt')])
        }
      }
    )
    // Main refuses the move after such a reply.
    expect(replies[0]?.flushIncomplete === true).toBe(places.length > 1)
    if (what === 'stays after a refused move') {
      onReleaseAbortedHandler?.({ transferId: 'tx-all' })
    }
    expect([
      ...dirtyTexts(store.getState()).map(([mode, , , text]) => `${mode}: ${text}`),
      ...unsavedCombinedDiffSections().map(({ section }) => `View all: ${section.modifiedContent}`)
    ]).toEqual(places)
    clearCombinedDiffViewMemory()
    close()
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
