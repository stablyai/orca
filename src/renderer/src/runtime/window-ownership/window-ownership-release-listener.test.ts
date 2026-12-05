import { afterEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf
} from '../../../../shared/window-ownership/window-claims'
import type {
  OwnershipReleaseRequest,
  OwnershipReleaseResponse
} from '../../../../shared/window-ownership/window-ownership-contracts'

type MockReleaseState = {
  openFiles: { id: string; worktreeId: string }[]
  unifiedTabsByWorktree: Record<
    string,
    { id: string; entityId: string; groupId: string; contentType: string }[]
  >
  tabsByWorktree: Record<string, { id: string; ptyId?: string }[]>
  terminalLayoutsByTabId: Record<string, { ptyIdsByLeafId?: Record<string, string> }>
  editorFlushCalls: string[]
  chatFlushCalls: number
  chatDraftsSettlePromise: Promise<void>
}

const mockState = vi.hoisted((): MockReleaseState => ({
  openFiles: [{ id: 'file-1', worktreeId: 'repo-a::/ws1' }],
  unifiedTabsByWorktree: {},
  tabsByWorktree: {},
  terminalLayoutsByTabId: {},
  editorFlushCalls: [],
  chatFlushCalls: 0,
  chatDraftsSettlePromise: Promise.resolve()
}))

vi.mock('@/store/index', () => ({
  useAppStore: {
    getState: () => mockState
  }
}))

vi.mock('@/components/editor/save/flush/editor-pending-flush', () => ({
  flushClosingEditorBuffers: (_state: unknown, fileIds: Iterable<string>) => {
    for (const id of fileIds) {
      mockState.editorFlushCalls.push(id)
    }
  },
  flushEditorFrames: vi.fn(async () => true),
  hasEditorFrameFlush: () => false
}))

vi.mock('@/components/native-chat/drafts/native-chat-composer-draft-persistence', () => ({
  flushNativeChatComposerDrafts: () => {
    mockState.chatFlushCalls += 1
  },
  nativeChatComposerDraftWritesSettled: () => mockState.chatDraftsSettlePromise
}))

import { installWindowOwnershipReleaseListener } from './window-ownership-release-listener'
import { captureOwnershipHeldInput } from './pty-ownership-release-hold'

describe('window ownership release draft flush (F2)', () => {
  const originalWindow = globalThis.window

  afterEach(() => {
    if (originalWindow === undefined) {
      Reflect.deleteProperty(globalThis, 'window')
    } else {
      globalThis.window = originalWindow
    }
    mockState.editorFlushCalls = []
    mockState.chatFlushCalls = 0
    mockState.chatDraftsSettlePromise = Promise.resolve()
  })

  it('flushes editor buffers and completes flushPendingSessionWrite even when chat draft settle exceeds budget', async () => {
    vi.useFakeTimers()
    const releaseRef: { handler: ((request: OwnershipReleaseRequest) => void) | null } = {
      handler: null
    }
    const replies: OwnershipReleaseResponse[] = []
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      writable: true,
      value: {
        api: {
          ownership: {
            windowKey: MAIN_WINDOW_KEY,
            windowKind: 'workspace',
            onRelease: (cb: (request: OwnershipReleaseRequest) => void) => {
              releaseRef.handler = cb
              return () => {
                releaseRef.handler = null
              }
            },
            onReleaseAborted: () => () => {},
            onMoved: () => () => {},
            replyReleased: (response: OwnershipReleaseResponse) => {
              replies.push(response)
            }
          },
          pty: { write: () => {} }
        }
      }
    })

    // Simulate a hanging chat-draft write that never settles within the budget.
    mockState.chatDraftsSettlePromise = new Promise<void>(() => {})
    let sessionWriteCompleted = false
    const flushPendingSessionWrite = vi.fn(async () => {
      await Promise.resolve()
      sessionWriteCompleted = true
    })

    const dispose = installWindowOwnershipReleaseListener({
      flushPendingSessionWrite,
      flushBudgetMs: 30
    })

    try {
      expect(releaseRef.handler).not.toBeNull()
      releaseRef.handler?.({
        transferId: 'tx-f2',
        workspaces: [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'repo-a::/ws1')]
      })

      // Advance past the 30 ms budget so replyReleased fires while chat-drafts is still hanging.
      await vi.advanceTimersByTimeAsync(35)

      expect(mockState.editorFlushCalls).toEqual(['file-1'])
      expect(mockState.chatFlushCalls).toBe(1)
      expect(flushPendingSessionWrite).toHaveBeenCalledTimes(1)
      expect(sessionWriteCompleted).toBe(true)
      expect(replies).toEqual([{ transferId: 'tx-f2', heldInput: {} }])
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('release flush exceeded 30ms budget with pending work: chat-drafts')
      )
    } finally {
      dispose()
      warnSpy.mockRestore()
      vi.useRealTimers()
    }
  })
})

describe('group-scoped release hold', () => {
  const originalWindow = globalThis.window
  const WS = 'repo-a::/ws1'

  afterEach(() => {
    if (originalWindow === undefined) {
      Reflect.deleteProperty(globalThis, 'window')
    } else {
      globalThis.window = originalWindow
    }
    mockState.unifiedTabsByWorktree = {}
    mockState.tabsByWorktree = {}
    mockState.terminalLayoutsByTabId = {}
  })

  function install(): {
    release: (request: OwnershipReleaseRequest) => void
    dispose: () => void
  } {
    const releaseRef: { handler: ((request: OwnershipReleaseRequest) => void) | null } = {
      handler: null
    }
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      writable: true,
      value: {
        api: {
          ownership: {
            windowKey: MAIN_WINDOW_KEY,
            windowKind: 'main',
            onRelease: (cb: (request: OwnershipReleaseRequest) => void) => {
              releaseRef.handler = cb
              return () => {}
            },
            onReleaseAborted: () => () => {},
            onMoved: () => () => {},
            replyReleased: () => {}
          },
          pty: { write: () => {} }
        }
      }
    })
    const dispose = installWindowOwnershipReleaseListener({
      flushPendingSessionWrite: async () => {}
    })
    return { release: (request) => releaseRef.handler?.(request), dispose }
  }

  function seedTwoGroups(): void {
    mockState.unifiedTabsByWorktree = {
      [WS]: [
        { id: 'u-out', entityId: 't-out', groupId: 'g-out', contentType: 'terminal' },
        { id: 'u-stay', entityId: 't-stay', groupId: 'g-stay', contentType: 'terminal' }
      ]
    }
    mockState.tabsByWorktree = {
      [WS]: [
        { id: 't-out', ptyId: 'pty-out' },
        { id: 't-stay', ptyId: 'pty-stay' }
      ]
    }
    mockState.terminalLayoutsByTabId = {
      't-out': { ptyIdsByLeafId: { left: 'pty-out', right: 'pty-out-split' } }
    }
  }

  it('holds keys only for the moving groups terminals, split panes included', () => {
    seedTwoGroups()
    const { release, dispose } = install()
    try {
      release({
        transferId: 'tx-group',
        workspaces: [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, WS)],
        groupIds: ['g-out']
      })
      expect(captureOwnershipHeldInput('pty-out', 'a')).toBe(true)
      expect(captureOwnershipHeldInput('pty-out-split', 'b')).toBe(true)
      expect(captureOwnershipHeldInput('pty-stay', 'c')).toBe(false)
    } finally {
      dispose()
    }
  })

  it('holds every terminal of the workspace for an unscoped release', () => {
    seedTwoGroups()
    const { release, dispose } = install()
    try {
      release({
        transferId: 'tx-workspace',
        workspaces: [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, WS)]
      })
      expect(captureOwnershipHeldInput('pty-out', 'a')).toBe(true)
      expect(captureOwnershipHeldInput('pty-stay', 'c')).toBe(true)
    } finally {
      dispose()
    }
  })
})
