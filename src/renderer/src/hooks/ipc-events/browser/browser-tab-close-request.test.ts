import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { personWorkspaceKey } from '../../../../../shared/workspace/identity/person-workspace-key'

const store = vi.hoisted((): { state: Record<string, unknown> } => ({ state: {} }))
vi.mock('../../../store/index', () => ({
  useAppStore: { getState: () => store.state }
}))
const closeWithReply = vi.hoisted(() => vi.fn())
vi.mock('./browser-tab-close-with-reply', () => ({ closeBrowserTabWithReply: closeWithReply }))

import { handleBrowserTabCloseRequest } from './browser-tab-close-request'

const VIEWED = personWorkspaceKey({ folderWorkspaceId: 'home', botId: 'ranger', accountId: 'dana' })
const replyTabClose = vi.fn()
const closeBrowserTab = vi.fn()
const closeBrowserPage = vi.fn()

beforeEach(() => {
  vi.stubGlobal('window', { api: { ui: { replyTabClose } } })
  store.state = {
    browserTabsByWorktree: {
      wt_own: [{ id: 'own-tab' }],
      [VIEWED]: [{ id: 'their-tab' }]
    },
    browserPagesByWorkspace: {
      'own-tab': [{ id: 'own-page', browserRuntimeEnvironmentId: null }],
      'their-tab': [
        { id: 'their-page', browserRuntimeEnvironmentId: null },
        { id: 'their-page-2', browserRuntimeEnvironmentId: null }
      ]
    },
    activeBrowserTabId: 'their-tab',
    activeBrowserTabIdByWorktree: {},
    closeBrowserTab,
    closeBrowserPage,
    // A watched workspace's environment is this computer's own.
    worktreesByRepo: {},
    runtimeEnvironments: []
  }
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

it.each([
  ['its tab', 'their-tab'],
  ['one of its pages', 'their-page'],
  ['its active tab, named by no id', null]
])("never closes %s in a teammate's viewed workspace", (_what, tabId) => {
  handleBrowserTabCloseRequest({ requestId: 'r1', tabId })

  expect(replyTabClose).toHaveBeenCalledWith(
    expect.objectContaining({ requestId: 'r1', code: 'browser_tab_not_found' })
  )
  expect(closeWithReply).not.toHaveBeenCalled()
  expect(closeBrowserTab).not.toHaveBeenCalled()
  expect(closeBrowserPage).not.toHaveBeenCalled()
})

it('still closes a tab in a workspace of its own', () => {
  handleBrowserTabCloseRequest({ requestId: 'r2', tabId: 'own-tab' })

  expect(closeWithReply).toHaveBeenCalledWith({
    requestId: 'r2',
    worktreeId: 'wt_own',
    workspaceId: 'own-tab',
    pageId: undefined
  })
})
