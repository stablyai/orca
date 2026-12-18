import { afterEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import {
  workspaceIdentityOf,
  type WindowClaim
} from '../../../../shared/window-ownership/window-claims'
import type { OwnershipMoveFailedNotice } from '../../../../shared/window-ownership/window-ownership-contracts'

const { toastError, callRuntimeRpc } = vi.hoisted(() => ({
  toastError: vi.fn(),
  callRuntimeRpc: vi.fn(async () => ({ ok: true }))
}))

vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), { error: toastError })
}))

vi.mock('@/store/index', () => ({
  useAppStore: {
    getState: () => ({ activeWorktreeId: null, activeWorkspaceExecutionHostId: null }),
    subscribe: () => () => {}
  }
}))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc
}))

import { registerWindowOwnershipMovedToast } from './window-ownership-moved-toast'

describe('window-ownership-moved-toast unsaved browser page retry', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    toastError.mockClear()
    callRuntimeRpc.mockClear()
  })

  it('dispatches exact Move anyway retries and never attaches an action to bystander notices', async () => {
    let onMoveFailed: ((notice: OwnershipMoveFailedNotice) => void) | null = null
    vi.stubGlobal('window', {
      api: {
        window: { key: 'win-solo' },
        runtime: { call: vi.fn() },
        ownership: {
          onMoved: () => () => {},
          onMoveFailed: (cb: (notice: OwnershipMoveFailedNotice) => void) => {
            onMoveFailed = cb
            return () => {}
          }
        }
      }
    })
    const unsubs: (() => void)[] = []
    registerWindowOwnershipMovedToast(unsubs)

    const ws = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'repo::/a')
    const claimA: WindowClaim = {
      kind: 'workspace',
      hostId: LOCAL_EXECUTION_HOST_ID,
      workspaceKey: 'repo::/a'
    }
    const claimB: WindowClaim = {
      kind: 'workspace',
      hostId: LOCAL_EXECUTION_HOST_ID,
      workspaceKey: 'repo::/b'
    }

    // Bystander notice gets no retry action.
    onMoveFailed!({
      workspaces: [ws],
      targetWindowKey: 'main',
      reason: 'other_window_unsaved_browser_page'
    })
    expect(toastError).toHaveBeenLastCalledWith('Another window has unsaved browser changes')

    // Batch release retry passes only the moved items.
    onMoveFailed!({
      workspaces: [ws],
      targetWindowKey: 'main',
      reason: 'unsaved_browser_page',
      retry: { kind: 'releaseItems', items: [claimA, claimB] }
    })
    const batchOpts = toastError.mock.calls.at(-1)?.[1]
    expect(batchOpts?.action?.label).toBe('Move anyway')
    batchOpts.action.onClick()
    await vi.waitFor(() =>
      expect(callRuntimeRpc).toHaveBeenLastCalledWith({ kind: 'local' }, 'window.release', {
        items: [claimA, claimB],
        discardUnsavedBrowserPages: true
      })
    )

    // Claim retry preserves destination window.
    onMoveFailed!({
      workspaces: [ws],
      targetWindowKey: 'win-dest',
      reason: 'unsaved_browser_page',
      retry: { kind: 'claim', items: [claimA], target: { windowKey: 'win-dest' } }
    })
    toastError.mock.calls.at(-1)?.[1]?.action?.onClick()
    await vi.waitFor(() =>
      expect(callRuntimeRpc).toHaveBeenLastCalledWith({ kind: 'local' }, 'window.claim', {
        item: claimA,
        target: { windowKey: 'win-dest' },
        cause: 'user',
        select: true,
        discardUnsavedBrowserPages: true
      })
    )

    // Single-tab pop-out to new-window retry re-creates a new window with discard flag.
    onMoveFailed!({
      workspaces: [ws],
      targetWindowKey: 'dead-new',
      reason: 'unsaved_browser_page',
      retry: { kind: 'moveTabs', workspace: ws, tabIds: ['tab-1'], target: 'new-window' }
    })
    toastError.mock.calls.at(-1)?.[1]?.action?.onClick()
    await vi.waitFor(() =>
      expect(callRuntimeRpc).toHaveBeenLastCalledWith({ kind: 'local' }, 'window.claim', {
        item: {
          kind: 'tab',
          hostId: LOCAL_EXECUTION_HOST_ID,
          workspaceKey: 'repo::/a',
          tabId: 'tab-1'
        },
        target: 'new-window',
        cause: 'user',
        select: true,
        discardUnsavedBrowserPages: true
      })
    )

    for (const u of unsubs) {
      u()
    }
  })
})
