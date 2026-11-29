import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { markHydratedBrowserPageHandles } from '@/store/slices/browser/hosts/browser-initialization-presentation-ownership'
import {
  discardStagedWebRuntimeBrowserTab,
  restageWebRuntimeBrowserTabHostingIntent,
  stageWebRuntimeBrowserTab
} from '@/runtime/browser/creation/web-runtime-browser-tab-staging'
import {
  clearRemoteBrowserPendingInitialOpen,
  isRemoteBrowserInitialOpenUrl,
  isRemoteBrowserPendingInitialOpen,
  markRemoteBrowserPendingInitialOpen,
  settleRemoteBrowserPendingInitialOpen,
  shouldShowRemoteBrowserNewTabPage,
  transferRemoteBrowserPendingInitialOpen
} from './remote-browser-initial-open'

const MALFORMED_UNC = '\\\\bad%host\\share'
const initialState = useAppStore.getState()
const marked: string[] = []

function mark(pageId: string): void {
  marked.push(pageId)
  markRemoteBrowserPendingInitialOpen(pageId)
}

function stage(url: string, clientHosted = false) {
  const staged = stageWebRuntimeBrowserTab({
    environmentId: 'env-1',
    worktreeId: 'wt-1',
    remotePageId: `remote-${marked.length}`,
    url,
    activate: true,
    clientHosted
  })
  if (staged) {
    marked.push(staged.pageId)
  }
  return staged
}

function setPageUrl(pageId: string, url: string): void {
  useAppStore.setState((state) => ({
    browserPagesByWorkspace: Object.fromEntries(
      Object.entries(state.browserPagesByWorkspace).map(([workspaceId, pages]) => [
        workspaceId,
        pages.map((page) => (page.id === pageId ? { ...page, url } : page))
      ])
    )
  }))
}

describe('remote browser pending initial open', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    for (const pageId of marked.splice(0)) {
      clearRemoteBrowserPendingInitialOpen(pageId)
    }
    // Handle records are replaced only through the ownership annotation the store checks.
    useAppStore.setState(
      {
        ...initialState,
        remoteBrowserPageHandlesByPageId: markHydratedBrowserPageHandles({
          ...initialState.remoteBrowserPageHandlesByPageId
        })
      },
      true
    )
    vi.useRealTimers()
  })

  it('only marks http(s) addresses and never throws on unparsable input', () => {
    expect(isRemoteBrowserInitialOpenUrl('https://example.com/docs')).toBe(true)
    expect(isRemoteBrowserInitialOpenUrl('http://localhost:3000')).toBe(true)
    expect(isRemoteBrowserInitialOpenUrl(undefined)).toBe(false)
    expect(isRemoteBrowserInitialOpenUrl('about:blank')).toBe(false)
    expect(isRemoteBrowserInitialOpenUrl('data:text/html,')).toBe(false)
    expect(isRemoteBrowserInitialOpenUrl('javascript:alert(1)')).toBe(false)
    expect(isRemoteBrowserInitialOpenUrl('file:///etc/hosts')).toBe(false)
    expect(isRemoteBrowserInitialOpenUrl(MALFORMED_UNC)).toBe(false)
  })

  it('holds 60s before settle, 20s after it, and leaves no timer once cleared', () => {
    mark('page-1')
    vi.advanceTimersByTime(59_999)
    expect(isRemoteBrowserPendingInitialOpen('page-1')).toBe(true)
    settleRemoteBrowserPendingInitialOpen('page-1')
    vi.advanceTimersByTime(19_999)
    expect(isRemoteBrowserPendingInitialOpen('page-1')).toBe(true)
    vi.advanceTimersByTime(1)
    expect(isRemoteBrowserPendingInitialOpen('page-1')).toBe(false)

    mark('page-1')
    mark('page-1')
    clearRemoteBrowserPendingInitialOpen('page-1')
    expect(isRemoteBrowserPendingInitialOpen('page-1')).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('moves a discarded staging open to its blank mirror row, and settles through it', () => {
    mark('staging-page')
    transferRemoteBrowserPendingInitialOpen('staging-page', 'mirror-page', true)
    marked.push('mirror-page')
    expect(isRemoteBrowserPendingInitialOpen('staging-page')).toBe(false)
    expect(isRemoteBrowserPendingInitialOpen('mirror-page')).toBe(true)
    settleRemoteBrowserPendingInitialOpen('staging-page')
    vi.advanceTimersByTime(20_000)
    expect(isRemoteBrowserPendingInitialOpen('mirror-page')).toBe(false)

    mark('staging-page')
    transferRemoteBrowserPendingInitialOpen('staging-page', 'committed-mirror', false)
    expect(isRemoteBrowserPendingInitialOpen('committed-mirror')).toBe(false)
  })

  it('hides the New Tab page only while a blank page is still opening', () => {
    expect(shouldShowRemoteBrowserNewTabPage(true, true)).toBe(false)
    expect(shouldShowRemoteBrowserNewTabPage(true, false)).toBe(true)
    expect(shouldShowRemoteBrowserNewTabPage(false, false)).toBe(false)
  })

  it('marks a staged server open and ends it on the host commit that follows its blank report', () => {
    const staged = stage('https://example.com/docs')!
    expect(isRemoteBrowserPendingInitialOpen(staged.pageId)).toBe(true)
    setPageUrl(staged.pageId, 'about:blank')
    expect(isRemoteBrowserPendingInitialOpen(staged.pageId)).toBe(true)
    setPageUrl(staged.pageId, 'https://example.com/docs')
    expect(isRemoteBrowserPendingInitialOpen(staged.pageId)).toBe(false)
  })

  it('follows placement: client-hosted stays unmarked, restage to the server marks, back clears, discard clears', () => {
    const staged = stage('https://example.com/', true)!
    expect(isRemoteBrowserPendingInitialOpen(staged.pageId)).toBe(false)
    const target = { environmentId: 'env-1', worktreeId: 'wt-1', remotePageId: 'remote-x' }
    const onServer = restageWebRuntimeBrowserTabHostingIntent(staged, {
      ...target,
      clientHosted: false,
      url: 'https://example.com/'
    })
    expect(isRemoteBrowserPendingInitialOpen(staged.pageId)).toBe(true)
    const onClient = restageWebRuntimeBrowserTabHostingIntent(onServer, {
      ...target,
      clientHosted: true
    })
    expect(isRemoteBrowserPendingInitialOpen(staged.pageId)).toBe(false)
    const backOnServer = restageWebRuntimeBrowserTabHostingIntent(onClient, {
      ...target,
      clientHosted: false,
      url: 'https://example.com/'
    })
    discardStagedWebRuntimeBrowserTab(backOnServer)
    expect(isRemoteBrowserPendingInitialOpen(staged.pageId)).toBe(false)
  })

  it('stages a malformed address without throwing or marking it', () => {
    const staged = stage(MALFORMED_UNC)
    expect(staged).not.toBeNull()
    expect(useAppStore.getState().remoteBrowserPageHandlesByPageId[staged!.pageId]?.staged).toBe(
      true
    )
    expect(isRemoteBrowserPendingInitialOpen(staged!.pageId)).toBe(false)
  })
})
