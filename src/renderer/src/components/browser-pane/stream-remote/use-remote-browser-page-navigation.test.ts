// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { createHarness } from './remote-browser-stream-lifecycle-test-harness'
import { useRemoteBrowserPageNavigation } from './use-remote-browser-page-navigation'
import type { BrowserTabInfo } from '../../../../../shared/browser/runtime/runtime-browser-contracts'
import type { BrowserPage } from '../../../../../shared/browser/workspaces/browser-workspace-types'

const INITIAL_HISTORY = useAppStore.getState().browserUrlHistory

beforeEach(() => {
  useAppStore.setState({ browserUrlHistory: [] })
})

afterEach(() => {
  useAppStore.setState({ browserUrlHistory: INITIAL_HISTORY })
})

function mountNavigation() {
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
  return renderHook(() =>
    useRemoteBrowserPageNavigation({
      browserTab,
      stagedPage: false,
      addressBarValue: '',
      setAddressBarValueFromPage: vi.fn(),
      lifecycle: createHarness().lifecycle,
      runtimeWorktree: 'wt-1',
      runtimeTarget: () => null,
      createRemoteOperationToken: () => null,
      isCurrentRemoteOperationToken: () => false,
      closeMissingRemotePage: vi.fn(),
      onSetUrl: vi.fn(),
      onUpdatePageState: vi.fn(),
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
})
