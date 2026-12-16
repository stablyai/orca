import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { workspaceIdentityOf } from '../../../../shared/window-ownership/window-claims'
import type {
  OwnershipReleaseRequest,
  OwnershipReleaseResponse
} from '../../../../shared/window-ownership/window-ownership-contracts'

const store = vi.hoisted(() => ({ openFiles: [] as { id: string; worktreeId: string }[] }))
vi.mock('@/store/index', () => ({
  useAppStore: {
    getState: () => ({
      openFiles: store.openFiles,
      tabsByWorktree: {
        'repo::/w1': [{ id: 'tab-1', ptyId: 'pty-1' }]
      },
      unifiedTabsByWorktree: {},
      terminalLayoutsByTabId: {}
    })
  }
}))

vi.mock('@/components/editor/save/flush/editor-pending-flush', () => ({
  flushClosingEditorBuffers: vi.fn(),
  flushEditorFrames: vi.fn(async () => true),
  hasEditorFrameFlush: vi.fn(() => false)
}))

vi.mock('@/lib/simulator/tabs/simulator-pane-shutdown-scheduler', () => ({
  cancelPendingSimulatorPaneShutdown: vi.fn()
}))

const overlay = vi.hoisted(() => ({
  settle: vi.fn(async (_envIds: readonly string[], _state: unknown) => true)
}))
vi.mock('@/runtime/workspace-layout/server/pure-client-desktop-overlay-sync', () => ({
  settleFrozenDesktopOverlays: overlay.settle
}))
vi.mock('@/runtime/web-session-tabs-sync/workspace-selection/mirrored-workspace-owner', () => ({
  mirroredRuntimeEnvironmentIdForWorkspace: (_state: unknown, key: string) =>
    key === 'repo::/w1' ? 'env-paired' : null
}))

import {
  installNativeChatDraftRecord,
  nextSavedAt
} from '@/components/native-chat/drafts/native-chat-composer-draft-memory'
import { persistNativeChatComposerDraft } from '@/components/native-chat/drafts/native-chat-composer-draft-persistence'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests
} from '@/components/native-chat/drafts/native-chat-composer-draft-storage'
import { clearNativeChatComposerDraftsForTests } from '@/components/native-chat/drafts/native-chat-draft-reset'
import { captureOwnershipHeldInput } from './pty-ownership-release-hold'
import { installWindowOwnershipReleaseListener } from './window-ownership-release-listener'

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

  it('omits flushIncomplete when all flush lanes settle within budget', async () => {
    dispose = installWindowOwnershipReleaseListener({
      flushPendingSessionWrite: async () => {},
      flushBudgetMs: 100
    })

    onReleaseHandler?.({
      transferId: 'tx-fast',
      workspaces: [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'repo::/w1')]
    })
    await vi.advanceTimersByTimeAsync(0)

    expect(replies).toEqual([{ transferId: 'tx-fast', heldInput: {} }])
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

  it('waits for the paired server’s desktop overlay and marks flushIncomplete when main did not take it', async () => {
    overlay.settle.mockResolvedValueOnce(false)
    dispose = installWindowOwnershipReleaseListener({
      flushPendingSessionWrite: async () => {},
      flushBudgetMs: 100
    })

    onReleaseHandler?.({
      transferId: 'tx-overlay',
      workspaces: [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'repo::/w1')]
    })
    await vi.advanceTimersByTimeAsync(0)

    expect(overlay.settle).toHaveBeenCalledWith(['env-paired'], expect.anything())
    expect(replies).toEqual([{ transferId: 'tx-overlay', heldInput: {}, flushIncomplete: true }])
  })

  it('saves the overlay only after editor frames delivered their drafts', async () => {
    const editorFlush = await import('@/components/editor/save/flush/editor-pending-flush')
    let finishFrames!: (done: boolean) => void
    vi.mocked(editorFlush.hasEditorFrameFlush).mockReturnValue(true)
    vi.mocked(editorFlush.flushEditorFrames).mockReturnValueOnce(
      new Promise<boolean>((resolve) => (finishFrames = resolve))
    )
    store.openFiles = [{ id: 'file-1', worktreeId: 'repo::/w1' }]
    try {
      dispose = installWindowOwnershipReleaseListener({
        flushPendingSessionWrite: async () => {},
        flushBudgetMs: 100
      })
      overlay.settle.mockClear()
      onReleaseHandler?.({
        transferId: 'tx-frames',
        workspaces: [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'repo::/w1')]
      })
      await vi.advanceTimersByTimeAsync(0)
      expect(overlay.settle).not.toHaveBeenCalled()

      finishFrames(true)
      await vi.advanceTimersByTimeAsync(0)
      expect(overlay.settle).toHaveBeenCalledTimes(1)
      expect(replies).toEqual([{ transferId: 'tx-frames', heldInput: {} }])
    } finally {
      store.openFiles = []
      vi.mocked(editorFlush.hasEditorFrameFlush).mockReturnValue(false)
    }
  })
})
