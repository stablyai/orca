import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  _resetPendingTabsForTests,
  beginPendingTab
} from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import {
  browserCreatePageNaming,
  closeAndReply,
  replyOnceInLayout
} from './browser-tab-layout-replies'

vi.mock('../../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

const WT = 'repo-1::/work/one'
const replyTabClose = vi.fn()
const replyTabCreate = vi.fn()

beforeEach(() => {
  vi.stubGlobal('window', { api: { ui: { replyTabClose, replyTabCreate } } })
})

afterEach(() => {
  _resetPendingTabsForTests()
  replyTabClose.mockReset()
  replyTabCreate.mockReset()
  vi.unstubAllGlobals()
})

/** A window whose close asks main first, as a layout-owner close does: settled by main's answer. */
function windowClosingThroughMain() {
  let answer: (outcome: string | null) => void = () => {}
  const state = {
    unifiedTabsByWorktree: {
      [WT]: [{ id: 'tab-bar-1', contentType: 'browser' as const, entityId: 'browser-tab-1' }]
    },
    closeBrowserTab: (browserTabId: string) => {
      answer = beginPendingTab('tab-bar-1', WT, browserTabId, { kind: 'close' })
    },
    closeBrowserPage: (pageId: string) => {
      answer = beginPendingTab(pageId, WT, 'browser-tab-1', { kind: 'close' })
    }
  }
  return { state, answer: (outcome: string | null) => answer(outcome) }
}

describe("a windowed server's browser close", () => {
  it("answers only once main dropped the tab, so the reply's frame no longer shows it", () => {
    const { state, answer } = windowClosingThroughMain()
    closeAndReply(state, 'close-1', 'browser-tab-1')
    expect(replyTabClose).not.toHaveBeenCalled()
    answer('tab-bar-1')
    expect(replyTabClose).toHaveBeenCalledWith({ requestId: 'close-1' })
  })

  it('answers a close main refused with an error, never as closed', () => {
    const { state, answer } = windowClosingThroughMain()
    closeAndReply(state, 'close-2', 'browser-tab-1', 'page-2')
    expect(replyTabClose).not.toHaveBeenCalled()
    answer(null)
    expect(replyTabClose).toHaveBeenCalledWith({
      requestId: 'close-2',
      error: 'browser_tab_close_refused'
    })
  })
})

describe("a windowed server's browser create from a caller that named no page", () => {
  it('opens under a page id main names the tab by, and answers once main holds that tab', () => {
    const naming = browserCreatePageNaming(undefined)
    expect(naming.namedByPage).toBe(true)
    expect(naming.browserPageId).toEqual(expect.any(String))
    // Main's open of a tab named by its page is pending under that page id.
    const answer = beginPendingTab(naming.browserPageId!, WT, naming.browserPageId!, {
      kind: 'open'
    })
    replyOnceInLayout('create-1', naming.browserPageId!, naming.browserPageId!)
    expect(replyTabCreate).not.toHaveBeenCalled()
    answer(naming.browserPageId!)
    expect(replyTabCreate).toHaveBeenCalledWith({
      requestId: 'create-1',
      browserPageId: naming.browserPageId
    })
  })

  it('answers an open main refused with its code, never with the page', () => {
    const naming = browserCreatePageNaming(undefined)
    // Without a page id here, the answer could not find main's open and would report success.
    expect(naming).toMatchObject({ browserPageId: expect.any(String), namedByPage: true })
    const answer = beginPendingTab(naming.browserPageId!, WT, naming.browserPageId!, {
      kind: 'open'
    })
    replyOnceInLayout('create-2', naming.browserPageId!, naming.browserPageId!)
    answer(null)
    expect(replyTabCreate).toHaveBeenCalledWith({
      requestId: 'create-2',
      error: 'browser_tab_not_found'
    })
  })
})
