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
      openFiles: [],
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

vi.mock('@/lib/simulator/tabs/simulator-pane-shutdown-timers', () => ({
  cancelPendingSimulatorPaneShutdown: vi.fn()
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
import { createPureClientFreezeController } from '@/runtime/workspace-layout/server/pure-client-desktop-overlay-sync'
import { createTestStore } from '@/store/testing/app-store-test-fixture'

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
