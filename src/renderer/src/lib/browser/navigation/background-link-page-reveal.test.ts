import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserPagePaletteActivationResult } from '@/lib/browser/palette/browser-page-palette-activation'
import { useAppStore } from '@/store'
import type { BrowserPage } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import {
  backgroundLinkPage,
  revealBackgroundLinkPage,
  type BackgroundLinkPage
} from './background-link-page-reveal'

const browser = vi.hoisted(() => ({
  activate: vi.fn((): BrowserPagePaletteActivationResult => ({ status: 'blocked' })),
  focus: vi.fn()
}))
vi.mock('@/lib/browser/palette/browser-page-palette-activation', () => ({
  activateBrowserPagePaletteResult: browser.activate
}))
vi.mock('@/components/browser-pane/host-guest/input/browser-focus', () => ({
  requestBrowserFocus: browser.focus
}))

const SSH_HOST = 'ssh:box'
const PAGE: BrowserPage = {
  id: 'page-1',
  workspaceId: 'bw-1',
  worktreeId: 'wt-remote',
  url: 'https://github.com/acme/app/pull/7',
  title: 'PR #7',
  loading: false,
  faviconUrl: null,
  canGoBack: false,
  canGoForward: false,
  loadError: null,
  createdAt: 1
}
const TAB: Tab = {
  id: 'tab-1',
  entityId: 'bw-1',
  groupId: 'group-1',
  worktreeId: 'wt-remote',
  executionHostId: SSH_HOST,
  contentType: 'browser',
  label: 'PR #7',
  customLabel: null,
  color: null,
  sortOrder: 0,
  createdAt: 1
}
const TARGET: BackgroundLinkPage = {
  worktreeId: 'wt-remote',
  workspaceId: 'bw-1',
  pageId: 'page-1',
  executionHostId: SSH_HOST
}

beforeEach(() => {
  browser.activate.mockClear()
  browser.focus.mockClear()
  useAppStore.setState({
    browserPagesByWorkspace: { 'bw-1': [PAGE] },
    unifiedTabsByWorktree: { 'wt-remote': [TAB] }
  })
})
afterEach(() => {
  vi.restoreAllMocks()
})

describe('the page a background open reported', () => {
  it("is pinned to its tab's execution host", () => {
    expect(backgroundLinkPage('wt-remote', 'page-1')).toEqual(TARGET)
  })

  it('is nothing once the page is gone or belongs to another workspace', () => {
    expect(backgroundLinkPage('wt-remote', 'page-gone')).toBeNull()
    expect(backgroundLinkPage('wt-other', 'page-1')).toBeNull()
  })
})

describe('Show', () => {
  it('activates that page on its host, then asks for focus in it', () => {
    browser.activate.mockReturnValue({
      status: 'activated',
      pageId: 'page-1',
      focusTarget: 'webview'
    })

    revealBackgroundLinkPage(TARGET)

    expect(browser.activate).toHaveBeenCalledWith(TARGET)
    expect(browser.focus).toHaveBeenCalledWith({ pageId: 'page-1', target: 'webview' })
  })

  it('reports a page closed since, without showing anything else instead', () => {
    const error = vi.spyOn(toast, 'error')
    browser.activate.mockReturnValue({ status: 'failed', reason: 'missing-page' })
    const activeWorktreeId = useAppStore.getState().activeWorktreeId

    revealBackgroundLinkPage(TARGET)

    expect(error).toHaveBeenCalledWith('Browser page no longer exists')
    expect(browser.focus).not.toHaveBeenCalled()
    expect(useAppStore.getState().activeWorktreeId).toBe(activeWorktreeId)
  })
})
