import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it } from 'vitest'
import {
  clearMobileBrowserViewModeState,
  getInitialMobileBrowserViewMode
} from '../browser/pane-view/mobile-browser-view-mode-state'
import { mountFixture } from '../test-support/rpc-recording/react-mounting/recorder-fixture-shape'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { markRpcDeliveryUnknown } from '../transport/rpc/rpc-delivery-ambiguity'
import type { RpcResponse } from '../transport/rpc/rpc-wire-types'
import { useMobileSessionContentCreateActions } from './use-mobile-session-content-create-actions'

const WORKTREE_ID = 'wt-1'

let renderer: ReactTestRenderer | null = null

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
  clearMobileBrowserViewModeState()
})

function readSentPageId(params: unknown): string {
  if (!params || typeof params !== 'object' || !('page' in params)) {
    throw new Error('Expected browser.tabCreate params to include page')
  }
  const { page } = params
  if (typeof page !== 'string' || page.length === 0) {
    throw new Error('Expected browser.tabCreate page to be a non-empty string')
  }
  return page
}

function mountCreateActions() {
  let sentParams: unknown
  let resolveCreate!: (response: RpcResponse) => void
  let rejectCreate!: (error: unknown) => void
  const client = mountFixture<RpcClient>({
    sendRequest: (method, params) => {
      if (method === 'browser.tabCreate') {
        sentParams = params
        return new Promise<RpcResponse>((resolve, reject) => {
          resolveCreate = resolve
          rejectCreate = reject
        })
      }
      throw new Error(`Unexpected RPC method: ${method}`)
    },
    getState: () => 'connected',
    onStateChange: () => () => {},
    getLastConnectedAt: () => 0
  })

  let actions!: ReturnType<typeof useMobileSessionContentCreateActions>
  const pendingBrowserFocusPageIdRef: { current: string | null } = { current: null }

  function Harness() {
    actions = useMobileSessionContentCreateActions(
      mountFixture<Parameters<typeof useMobileSessionContentCreateActions>[0]>({
        worktreeId: WORKTREE_ID,
        client,
        tabSwitchSeqRef: { current: 0 },
        setCreatingBrowser: () => {},
        creatingMarkdown: false,
        setCreatingMarkdown: () => {},
        setCreateError: () => {},
        pendingBrowserFocusPageIdRef,
        handleCreateBrowserRef: { current: null },
        browserScreencastSupportedRef: { current: true },
        scheduleDelayedAction: () => {},
        showToast: () => {},
        fetchSessionTabs: () => Promise.resolve(),
        fetchPendingBrowserSessionTabs: () => Promise.resolve()
      })
    )
    return null
  }

  act(() => {
    renderer = create(createElement(Harness))
  })

  return {
    getActions: () => actions,
    getSentPageId: () => readSentPageId(sentParams),
    replyCreate: (response: RpcResponse) => resolveCreate(response),
    rejectCreate: (error: unknown) => rejectCreate(error),
    pendingBrowserFocusPageIdRef
  }
}

describe('useMobileSessionContentCreateActions mobile origin mark', () => {
  it('marks the preallocated page id before browser.tabCreate replies so early snapshot mounts start in mobile view', async () => {
    const harness = mountCreateActions()

    let createPromise!: Promise<boolean>
    act(() => {
      createPromise = harness.getActions().handleCreateBrowser('https://example.com')
    })

    const sentPageId = harness.getSentPageId()

    // A session.tabs snapshot arriving while the host still loads the URL mounts the pane before RPC replies.
    expect(getInitialMobileBrowserViewMode(WORKTREE_ID, sentPageId, 'https://example.com')).toBe(
      'mobile'
    )

    await act(async () => {
      harness.replyCreate({
        id: '1',
        ok: true,
        result: { browserPageId: sentPageId }
      })
      expect(await createPromise).toBe(true)
    })

    expect(getInitialMobileBrowserViewMode(WORKTREE_ID, sentPageId, 'https://example.com')).toBe(
      'mobile'
    )
    expect(harness.pendingBrowserFocusPageIdRef.current).toBe(sentPageId)
  })

  it('moves the mobile origin mark to the host-minted id when an older host ignores tabCreate.page', async () => {
    const harness = mountCreateActions()

    let createPromise!: Promise<boolean>
    act(() => {
      createPromise = harness.getActions().handleCreateBrowser('https://example.com')
    })

    const sentPageId = harness.getSentPageId()
    expect(getInitialMobileBrowserViewMode(WORKTREE_ID, sentPageId, 'https://example.com')).toBe(
      'mobile'
    )

    await act(async () => {
      harness.replyCreate({
        id: '1',
        ok: true,
        result: { browserPageId: 'host-minted-page' }
      })
      expect(await createPromise).toBe(true)
    })

    expect(getInitialMobileBrowserViewMode(WORKTREE_ID, sentPageId, 'https://example.com')).toBe(
      'web'
    )
    expect(
      getInitialMobileBrowserViewMode(WORKTREE_ID, 'host-minted-page', 'https://example.com')
    ).toBe('mobile')
  })

  it('clears the provisional mobile origin mark when the host refuses browser.tabCreate', async () => {
    const harness = mountCreateActions()

    let createPromise!: Promise<boolean>
    act(() => {
      createPromise = harness.getActions().handleCreateBrowser('https://example.com')
    })

    const sentPageId = harness.getSentPageId()
    expect(getInitialMobileBrowserViewMode(WORKTREE_ID, sentPageId, 'https://example.com')).toBe(
      'mobile'
    )

    await act(async () => {
      harness.replyCreate({
        id: '1',
        ok: false,
        error: { code: 'invalid_argument', message: 'Browser profile was not found' }
      })
      expect(await createPromise).toBe(false)
    })

    expect(getInitialMobileBrowserViewMode(WORKTREE_ID, sentPageId, 'https://example.com')).toBe(
      'web'
    )
  })

  it('clears the provisional mark on known-unsent pre-send throws but preserves it on delivery-unknown failures', async () => {
    const preSendHarness = mountCreateActions()
    let preSendPromise!: Promise<boolean>
    act(() => {
      preSendPromise = preSendHarness.getActions().handleCreateBrowser('https://example.com')
    })
    const preSendPageId = preSendHarness.getSentPageId()
    expect(getInitialMobileBrowserViewMode(WORKTREE_ID, preSendPageId, 'https://example.com')).toBe(
      'mobile'
    )

    // Unmount before rejection to ensure module-level cleanup still runs.
    act(() => renderer?.unmount())
    renderer = null
    await act(async () => {
      preSendHarness.rejectCreate(new Error('Client closed'))
      expect(await preSendPromise).toBe(false)
    })
    expect(getInitialMobileBrowserViewMode(WORKTREE_ID, preSendPageId, 'https://example.com')).toBe(
      'web'
    )

    const timeoutHarness = mountCreateActions()
    let timeoutPromise!: Promise<boolean>
    act(() => {
      timeoutPromise = timeoutHarness.getActions().handleCreateBrowser('https://example.com')
    })
    const timeoutPageId = timeoutHarness.getSentPageId()
    await act(async () => {
      timeoutHarness.rejectCreate(markRpcDeliveryUnknown(new Error('Request timed out')))
      expect(await timeoutPromise).toBe(false)
    })
    expect(getInitialMobileBrowserViewMode(WORKTREE_ID, timeoutPageId, 'https://example.com')).toBe(
      'mobile'
    )
  })
})
