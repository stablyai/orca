import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  clearMobileBrowserViewModeState,
  getInitialMobileBrowserViewMode
} from '../browser/pane-view/mobile-browser-view-mode-state'
import type { PendingBrowserFocusOrigin } from '../browser/tab-navigation/pending-browser-tab-create'
import { mountFixture } from '../test-support/rpc-recording/react-mounting/recorder-fixture-shape'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { markRpcDeliveryUnknown } from '../transport/rpc/rpc-delivery-ambiguity'
import type { RpcResponse } from '../transport/rpc/rpc-wire-types'
import { runAcceptedMobileSessionTabsEffects } from './tabs/mobile-session-tabs-accepted-effects'
import type { MobileSessionTab } from './tabs/mobile-session-tabs'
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

function makeBrowserTab(id: string, browserPageId: string): MobileSessionTab {
  return {
    id,
    type: 'browser',
    title: 'Example',
    isActive: false,
    browserWorkspaceId: `ws-${id}`,
    browserPageId,
    url: 'https://example.com/',
    loading: false,
    loadError: null,
    canGoBack: false,
    canGoForward: false
  }
}

function mountCreateActions(options?: {
  initialActiveTabId?: string | null
  browserScreencastSupported?: boolean | null
  binaryScreencastGranted?: boolean
  onFetchSessionTabs?: (sessionTabsRef: { current: MobileSessionTab[] }) => void
}) {
  const sentRequests: unknown[] = []
  let resolveCreate!: (response: RpcResponse) => void
  let rejectCreate!: (error: unknown) => void
  const client = mountFixture<RpcClient>({
    sendRequest: (method, params) => {
      if (method === 'browser.tabCreate') {
        sentRequests.push(params)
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
  const pendingBrowserFocusOriginRef: { current: PendingBrowserFocusOrigin | null } = {
    current: null
  }
  const sessionTabsRef: { current: MobileSessionTab[] } = { current: [] }
  const activeSessionTabIdRef: { current: string | null } = {
    current: options?.initialActiveTabId ?? 'term-tab-1'
  }
  const switchedTabs: MobileSessionTab[] = []
  const toasts: string[] = []
  const switchSessionTabRef = {
    current: (tab: MobileSessionTab) => {
      switchedTabs.push(tab)
      activeSessionTabIdRef.current = tab.id
    }
  }
  const browserScreencastSupportedRef = {
    current:
      options?.browserScreencastSupported !== undefined ? options.browserScreencastSupported : true
  }
  const binaryScreencastGrantedRef = {
    current: options?.binaryScreencastGranted !== undefined ? options.binaryScreencastGranted : true
  }
  const fetchSessionTabs = vi.fn(async () => {
    options?.onFetchSessionTabs?.(sessionTabsRef)
  })

  function Harness(props: { connState: 'connected' | 'reconnecting' }) {
    actions = useMobileSessionContentCreateActions(
      mountFixture<Parameters<typeof useMobileSessionContentCreateActions>[0]>({
        worktreeId: WORKTREE_ID,
        client,
        connState: props.connState,
        creatingBrowser: false,
        setCreatingBrowser: () => {},
        creatingMarkdown: false,
        setCreatingMarkdown: () => {},
        setCreateError: () => {},
        pendingBrowserFocusPageIdRef,
        pendingBrowserFocusOriginRef,
        activeSessionTabIdRef,
        sessionTabsRef,
        switchSessionTabRef,
        handleCreateBrowserRef: { current: null },
        browserScreencastSupportedRef,
        binaryScreencastGrantedRef,
        scheduleDelayedAction: () => {},
        showToast: (msg) => {
          toasts.push(typeof msg === 'string' ? msg : '')
        },
        fetchSessionTabs,
        fetchPendingBrowserSessionTabs: () => Promise.resolve()
      })
    )
    return null
  }

  act(() => {
    renderer = create(createElement(Harness, { connState: 'connected' }))
  })

  return {
    getActions: () => actions,
    getSentRequests: () => sentRequests,
    getSentPageId: () => readSentPageId(sentRequests.at(-1)),
    replyCreate: (response: RpcResponse) => resolveCreate(response),
    rejectCreate: (error: unknown) => rejectCreate(error),
    setConnState: (connState: 'connected' | 'reconnecting') => {
      act(() => {
        renderer?.update(createElement(Harness, { connState }))
      })
    },
    pendingBrowserFocusPageIdRef,
    pendingBrowserFocusOriginRef,
    activeSessionTabIdRef,
    sessionTabsRef,
    switchedTabs,
    toasts,
    fetchSessionTabs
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

  it('requires both native screencastBinary grant and host browserScreencastSupported before creating', async () => {
    const missingGrant = mountCreateActions({
      binaryScreencastGranted: false,
      browserScreencastSupported: true
    })
    await act(async () => {
      expect(await missingGrant.getActions().handleCreateBrowser('https://example.com')).toBe(false)
    })
    expect(missingGrant.getSentRequests()).toHaveLength(0)
    expect(missingGrant.toasts).toEqual(['Update the Orca app to stream browser tabs here.'])
    act(() => renderer?.unmount())
    renderer = null

    const missingHost = mountCreateActions({
      binaryScreencastGranted: true,
      browserScreencastSupported: false
    })
    await act(async () => {
      expect(await missingHost.getActions().handleCreateBrowser('https://example.com')).toBe(false)
    })
    expect(missingHost.getSentRequests()).toHaveLength(0)
    expect(missingHost.toasts).toEqual(["This host can't stream browser tabs"])
  })

  it('adopts an already-committed browser tab on retry after lost reply without a second tabCreate RPC and respects focus-steal guard', async () => {
    let committedPageId: string | null = null
    const harness = mountCreateActions({
      initialActiveTabId: 'term-tab-1',
      onFetchSessionTabs: (tabsRef) => {
        if (committedPageId) {
          tabsRef.current = [makeBrowserTab('browser-tab-1', committedPageId)]
        }
      }
    })

    // 1. Send browser.tabCreate -> host commits -> reply lost on socket drop.
    let firstAttempt!: Promise<boolean>
    act(() => {
      firstAttempt = harness.getActions().handleCreateBrowser('https://example.com')
    })
    const provisionalPageId = harness.getSentPageId()
    committedPageId = provisionalPageId

    await act(async () => {
      harness.rejectCreate(markRpcDeliveryUnknown(new Error('Connection closed after send')))
      expect(await firstAttempt).toBe(false)
    })
    expect(harness.getSentRequests()).toHaveLength(1)

    // User manually switches to another tab before retrying -> retry must adopt tab WITHOUT stealing focus!
    harness.activeSessionTabIdRef.current = 'term-tab-2'

    let retryAttempt!: Promise<boolean>
    await act(async () => {
      retryAttempt = harness.getActions().handleCreateBrowser('https://example.com')
      expect(await retryAttempt).toBe(true)
    })

    // Zero additional browser.tabCreate RPCs; still on user's chosen tab!
    expect(harness.getSentRequests()).toHaveLength(1)
    expect(harness.switchedTabs).toHaveLength(0)
    expect(harness.activeSessionTabIdRef.current).toBe('term-tab-2')
  })

  it('reuses the exact same provisionalPageId when retrying after lost reply if tab was not yet committed in inventory', async () => {
    const harness = mountCreateActions({ initialActiveTabId: 'term-tab-1' })

    let firstAttempt!: Promise<boolean>
    act(() => {
      firstAttempt = harness.getActions().handleCreateBrowser('https://example.com')
    })
    const firstPageId = harness.getSentPageId()

    await act(async () => {
      harness.rejectCreate(markRpcDeliveryUnknown(new Error('Request timed out')))
      expect(await firstAttempt).toBe(false)
    })

    // Retry when inventory still has no tab -> sends browser.tabCreate with exact same provisionalPageId.
    let secondAttempt!: Promise<boolean>
    await act(async () => {
      secondAttempt = harness.getActions().handleCreateBrowser('https://example.com')
      await Promise.resolve()
    })
    expect(harness.getSentRequests()).toHaveLength(2)
    expect(harness.getSentPageId()).toBe(firstPageId)

    const landedTab = makeBrowserTab('browser-tab-1', firstPageId)
    harness.sessionTabsRef.current = [landedTab]
    await act(async () => {
      harness.replyCreate({
        id: '2',
        ok: true,
        result: { browserPageId: firstPageId }
      })
      expect(await secondAttempt).toBe(true)
    })
    expect(harness.switchedTabs).toEqual([landedTab])
  })

  it('focuses immediately when inventory snapshot arrives before browser.tabCreate unary reply and reconciles cleanly when reply lands', async () => {
    const harness = mountCreateActions({ initialActiveTabId: 'term-tab-1' })

    let createPromise!: Promise<boolean>
    act(() => {
      createPromise = harness.getActions().handleCreateBrowser('https://example.com')
    })
    const provisionalPageId = harness.getSentPageId()
    expect(harness.pendingBrowserFocusPageIdRef.current).toBe(provisionalPageId)

    // Early session.tabs stream snapshot arrives BEFORE unary browser.tabCreate reply!
    const earlyTab = makeBrowserTab('browser-tab-early', provisionalPageId)
    harness.sessionTabsRef.current = [earlyTab]
    runAcceptedMobileSessionTabsEffects({
      effectiveTabs: harness.sessionTabsRef.current,
      source: 'stream',
      getPendingBrowserPageId: () => harness.pendingBrowserFocusPageIdRef.current,
      clearPendingBrowserPageId: (pageId) => {
        if (harness.pendingBrowserFocusPageIdRef.current === pageId) {
          harness.pendingBrowserFocusPageIdRef.current = null
        }
      },
      activateBrowserTab: (tab) => {
        harness.switchedTabs.push(tab)
        harness.activeSessionTabIdRef.current = tab.id
      },
      markActiveMarkdownStale: () => {}
    })

    expect(harness.switchedTabs).toEqual([earlyTab])
    expect(harness.pendingBrowserFocusPageIdRef.current).toBeNull()

    // Now the unary browser.tabCreate reply lands -> reconciles cleanly with no duplicate switch.
    await act(async () => {
      harness.replyCreate({
        id: '1',
        ok: true,
        result: { browserPageId: provisionalPageId }
      })
      expect(await createPromise).toBe(true)
    })
    expect(harness.switchedTabs).toEqual([earlyTab])
  })

  it('reconciles retained delivery-unknown create intent automatically on reconnect without sending a second tabCreate RPC', async () => {
    let committedPageId: string | null = null
    const harness = mountCreateActions({
      initialActiveTabId: 'term-tab-1',
      onFetchSessionTabs: (tabsRef) => {
        if (committedPageId) {
          tabsRef.current = [makeBrowserTab('browser-tab-reconnected', committedPageId)]
        }
      }
    })

    let firstAttempt!: Promise<boolean>
    act(() => {
      firstAttempt = harness.getActions().handleCreateBrowser('https://example.com')
    })
    committedPageId = harness.getSentPageId()

    await act(async () => {
      harness.rejectCreate(markRpcDeliveryUnknown(new Error('Socket disconnected')))
      expect(await firstAttempt).toBe(false)
    })
    harness.setConnState('reconnecting')

    // Reconnect occurs while user stayed on term-tab-1 -> reconciles via fetchSessionTabs, adopts and focuses tab, 0 extra tabCreate RPCs.
    await act(async () => {
      harness.setConnState('connected')
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(harness.getSentRequests()).toHaveLength(1)
    expect(harness.switchedTabs).toHaveLength(1)
    const switchedTab = harness.switchedTabs[0]
    expect(switchedTab?.type === 'browser' ? switchedTab.browserPageId : null).toBe(committedPageId)
  })
})
