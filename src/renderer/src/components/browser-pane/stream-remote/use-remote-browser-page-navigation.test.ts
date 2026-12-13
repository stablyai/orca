// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { createHarness } from './remote-browser-stream-lifecycle-test-harness'
import { useRemoteBrowserPageNavigation } from './use-remote-browser-page-navigation'
import type { BrowserTabInfo } from '../../../../../shared/browser/runtime/runtime-browser-contracts'
import type { BrowserPage } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import type { BrowserTabPageState } from '@/store/slices/browser/browser-slice-contract'
import { markHydratedBrowserPageHandles } from '@/store/slices/browser/hosts/browser-initialization-presentation-ownership'
import { makeSnapshot } from '@/runtime/web-session-tabs-sync/testing/web-session-tabs-sync.test-fixture'
import { toRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { pairedMachineBrowserLoadErrorChanges } from '@/runtime/web-session-tabs-sync/identity/paired-machine-browser-load-errors'

const { callRuntimeRpc } = vi.hoisted(() => ({
  callRuntimeRpc: vi.fn<(...args: [unknown, string, { url?: string }]) => Promise<unknown>>()
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc }))

const INITIAL_HISTORY = useAppStore.getState().browserUrlHistory

beforeEach(() => {
  useAppStore.setState({ browserUrlHistory: [] })
  callRuntimeRpc.mockImplementation(async (_target, _method, params) => ({
    url: params.url,
    title: 'Inbox'
  }))
})

afterEach(() => {
  useAppStore.setState({ browserUrlHistory: INITIAL_HISTORY })
})

function mountNavigation(
  onUpdatePageState: (pageId: string, updates: BrowserTabPageState) => void = vi.fn()
) {
  const browserTab: BrowserPage = {
    id: 'page-1',
    workspaceId: 'workspace-1',
    worktreeId: 'wt-1',
    url: 'about:blank',
    title: '',
    loading: false,
    faviconUrl: null,
    canGoBack: false,
    canGoForward: false,
    loadError: null,
    createdAt: 1
  }
  const harness = createHarness()
  harness.identity.tabId = browserTab.id
  harness.seedStoredHandle({ environmentId: 'env-1', remotePageId: 'host-page-1' })
  const { tokens } = harness.lifecycle
  return renderHook(() =>
    useRemoteBrowserPageNavigation({
      browserTab,
      stagedPage: false,
      addressBarValue: '',
      setAddressBarValueFromPage: vi.fn(),
      lifecycle: harness.lifecycle,
      runtimeWorktree: 'wt-1',
      runtimeTarget: () => ({ kind: 'environment', environmentId: 'env-1' }),
      createRemoteOperationToken: () => tokens.createOperationToken(),
      isCurrentRemoteOperationToken: (token) => tokens.isCurrent(token),
      closeMissingRemotePage: vi.fn(),
      onSetUrl: vi.fn(),
      onUpdatePageState,
      setPaneNotice: vi.fn(),
      setPaneBusy: vi.fn()
    })
  ).result.current
}

function tabInfo(url: string, title: string): BrowserTabInfo {
  return { browserPageId: 'page-1', index: 0, active: true, url, title }
}

function visits(url: string): number | undefined {
  return useAppStore.getState().browserUrlHistory.find((entry) => entry.url === url)?.visitCount
}

describe('remote page history visits', () => {
  const INBOX = 'https://example.com/inbox'

  it.each([
    {
      name: 'one load with four title changes',
      urls: [INBOX],
      titles: 4,
      visits: 1
    },
    {
      name: 'a revisit after another page',
      urls: [INBOX, 'https://example.com/sent', INBOX],
      titles: 2,
      visits: 2
    }
  ])('$name counts $visits visit(s) of the inbox', ({ urls, titles, visits: expected }) => {
    const { applyRemoteTabInfo } = mountNavigation()
    for (const url of urls) {
      for (let title = 0; title <= titles; title++) {
        applyRemoteTabInfo(tabInfo(url, `Page (${title})`))
      }
    }
    expect(visits(INBOX)).toBe(expected)
  })

  it('renames the row on a title change', () => {
    const { applyRemoteTabInfo } = mountNavigation()
    applyRemoteTabInfo(tabInfo(INBOX, 'Inbox'))
    applyRemoteTabInfo(tabInfo(INBOX, 'Inbox (3)'))
    expect(useAppStore.getState().browserUrlHistory[0]?.title).toBe('Inbox (3)')
  })

  it('brings a removed row back when the same URL is submitted again', async () => {
    const { applyRemoteTabInfo, runRemoteNavigation } = mountNavigation()
    applyRemoteTabInfo(tabInfo(INBOX, 'Inbox'))
    useAppStore.getState().removeBrowserHistoryEntry(INBOX)
    applyRemoteTabInfo(tabInfo(INBOX, 'Inbox (3)'))
    expect(visits(INBOX)).toBeUndefined()
    await runRemoteNavigation('browser.goto', INBOX)
    expect(visits(INBOX)).toBe(1)
  })

  it('counts a goto once when the new URL is applied before the goto returns', async () => {
    const SENT = 'https://example.com/sent'
    let finishGoto = (): void => {}
    callRuntimeRpc.mockImplementation(
      () =>
        new Promise((resolve) => {
          finishGoto = () => resolve({ url: SENT, title: 'Sent' })
        })
    )
    const { applyRemoteTabInfo, runRemoteNavigation } = mountNavigation()
    applyRemoteTabInfo(tabInfo(INBOX, 'Inbox'))
    const goto = runRemoteNavigation('browser.goto', SENT)
    await vi.waitFor(() => expect(callRuntimeRpc).toHaveBeenCalled())
    applyRemoteTabInfo(tabInfo(SENT, 'Sent'))
    finishGoto()
    await goto
    expect(visits(SENT)).toBe(1)
  })

  it('counts nothing when a goto leaves the previous page showing', async () => {
    callRuntimeRpc.mockResolvedValue({ url: INBOX, title: 'Inbox' })
    const { applyRemoteTabInfo, runRemoteNavigation } = mountNavigation()
    applyRemoteTabInfo(tabInfo(INBOX, 'Inbox'))
    useAppStore.getState().removeBrowserHistoryEntry(INBOX)
    await runRemoteNavigation('browser.goto', 'https://example.com/report.zip')
    expect(useAppStore.getState().browserUrlHistory).toEqual([])
  })

  it('counts nothing when a goto fails', async () => {
    callRuntimeRpc.mockRejectedValue(new Error('net::ERR_FAILED'))
    const { applyRemoteTabInfo, runRemoteNavigation } = mountNavigation()
    applyRemoteTabInfo(tabInfo(INBOX, 'Inbox'))
    useAppStore.getState().removeBrowserHistoryEntry(INBOX)
    await runRemoteNavigation('browser.goto', INBOX)
    expect(useAppStore.getState().browserUrlHistory).toEqual([])
  })
})

// Review: a stream open or failed navigation reads browser.tabShow from the WSL host, which answers no
// error for a page the machine renders, and the machine resends no unchanged frame.
describe("a relayed WSL host page's load error", () => {
  const MACHINE = '6847da7c-1d2e-4f50-9a61-0c3b5e7d8f90'
  const RELAYED = toRelayedWslHostEnvironmentId({
    pairedEnvironmentId: MACHINE,
    hostEnvironmentId: 'wsl:orca-qa-bots1'
  })
  const FAILURE = {
    code: -105,
    description: 'ERR_NAME_NOT_RESOLVED',
    validatedUrl: 'https://x.invalid/'
  }
  const INITIAL = useAppStore.getState()

  afterEach(() => {
    useAppStore.setState({
      browserTabsByWorktree: INITIAL.browserTabsByWorktree,
      browserPagesByWorkspace: INITIAL.browserPagesByWorkspace,
      remoteBrowserPageHandlesByPageId: markHydratedBrowserPageHandles({
        ...INITIAL.remoteBrowserPageHandlesByPageId
      })
    })
  })

  function seed(environmentId: string): void {
    const row = {
      url: 'https://x.invalid/',
      title: 'x',
      loading: false,
      faviconUrl: null,
      canGoBack: false,
      canGoForward: false,
      loadError: null,
      createdAt: 1
    }
    useAppStore.setState({
      browserTabsByWorktree: {
        'wt-1': [{ ...row, id: 'workspace-1', worktreeId: 'wt-1', activePageId: 'page-1' }]
      },
      browserPagesByWorkspace: {
        'workspace-1': [{ ...row, id: 'page-1', workspaceId: 'workspace-1', worktreeId: 'wt-1' }]
      },
      remoteBrowserPageHandlesByPageId: markHydratedBrowserPageHandles({
        'page-1': { environmentId, remotePageId: 'host-page-1' }
      })
    })
  }

  /** The machine's frame, written as the Mac takes it. */
  function receiveMachineFrame(): void {
    const state = useAppStore.getState()
    const frame = makeSnapshot([], {
      worktree: 'wt-1',
      hostedBrowserLoadErrors: { 'host-page-1': FAILURE }
    })
    for (const [pageId, loadError] of pairedMachineBrowserLoadErrorChanges(
      state,
      frame,
      MACHINE,
      RELAYED
    )) {
      state.updateBrowserPageState(pageId, { loadError })
    }
  }

  const pageLoadError = () =>
    useAppStore.getState().browserPagesByWorkspace['workspace-1']?.[0]?.loadError
  const writeToStore = (pageId: string, updates: BrowserTabPageState) =>
    useAppStore.getState().updateBrowserPageState(pageId, updates)

  it("keeps the machine's error through the host's tab read", () => {
    seed(RELAYED)
    receiveMachineFrame()
    expect(pageLoadError()).toEqual(FAILURE)
    const { applyRemoteTabInfo } = mountNavigation(writeToStore)
    applyRemoteTabInfo({ ...tabInfo('https://x.invalid/', 'x'), loadError: null })
    expect(pageLoadError()).toEqual(FAILURE)
  })

  it("still takes any other server's error from its tab read", () => {
    seed('env-1')
    useAppStore.getState().updateBrowserPageState('page-1', { loadError: FAILURE })
    const { applyRemoteTabInfo } = mountNavigation(writeToStore)
    applyRemoteTabInfo({ ...tabInfo('https://x.invalid/', 'x'), loadError: null })
    expect(pageLoadError()).toBeNull()
  })
})
