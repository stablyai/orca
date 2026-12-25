// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../../shared/workspace/identity/floating-workspace-id'
import {
  folderWorkspaceKey,
  worktreeWorkspaceKey
} from '../../../../../../shared/workspace/identity/workspace-scope'
import { consumeBrowserFocusRequest } from '@/lib/browser/navigation/browser-focus'
import {
  tryFocusActiveBrowserAddressBar,
  type ActiveBrowserAddressBarFocusState
} from './focus-active-browser-address-bar'

type BrowserPageFixture =
  ActiveBrowserAddressBarFocusState['browserPagesByWorkspace'][string][number]
type BrowserWorkspaceFixture =
  ActiveBrowserAddressBarFocusState['browserTabsByWorktree'][string][number]
type TabFixture = ActiveBrowserAddressBarFocusState['unifiedTabsByWorktree'][string][number]

function makeBrowserPage(
  id: string,
  overrides: Partial<BrowserPageFixture> = {}
): BrowserPageFixture {
  return {
    id,
    workspaceId: 'bw-1',
    worktreeId: 'wt-1',
    url: 'https://dev.mi.com',
    title: 'Xiaomi',
    loading: false,
    faviconUrl: null,
    canGoBack: false,
    canGoForward: false,
    loadError: null,
    createdAt: 1,
    ...overrides
  }
}

function makeBrowserWorkspace(
  id: string,
  worktreeId: string,
  activePageId: string
): BrowserWorkspaceFixture {
  return {
    id,
    worktreeId,
    label: 'Browser',
    activePageId,
    url: 'https://dev.mi.com',
    title: 'Xiaomi',
    loading: false,
    faviconUrl: null,
    canGoBack: false,
    canGoForward: false,
    loadError: null,
    createdAt: 1
  }
}

function makeTab(
  id: string,
  entityId: string,
  groupId: string,
  worktreeId: string,
  contentType: TabFixture['contentType'],
  sortOrder: number
): TabFixture {
  return {
    id,
    entityId,
    groupId,
    worktreeId,
    contentType,
    label: contentType === 'browser' ? 'Browser' : 'Terminal',
    customLabel: null,
    color: null,
    sortOrder,
    createdAt: sortOrder + 1
  }
}

function makeState(
  overrides: Partial<ActiveBrowserAddressBarFocusState> = {}
): ActiveBrowserAddressBarFocusState {
  const worktreeId = 'wt-1'
  return {
    activeView: 'terminal',
    activeModal: 'none',
    activeWorkspaceKey: worktreeWorkspaceKey(worktreeId),
    activeWorktreeId: worktreeId,
    activeTabType: 'browser',
    activeBrowserTabId: 'bw-1',
    activeGroupIdByWorktree: { [worktreeId]: 'g-1' },
    groupsByWorktree: {
      [worktreeId]: [
        { id: 'g-1', worktreeId, activeTabId: 'tab-browser', tabOrder: ['tab-browser'] }
      ]
    },
    unifiedTabsByWorktree: {
      [worktreeId]: [makeTab('tab-browser', 'bw-1', 'g-1', worktreeId, 'browser', 0)]
    },
    browserTabsByWorktree: {
      [worktreeId]: [makeBrowserWorkspace('bw-1', worktreeId, 'page-1')]
    },
    browserPagesByWorkspace: {
      'bw-1': [makeBrowserPage('page-1')]
    },
    ...overrides
  }
}

afterEach(() => {
  document.body.innerHTML = ''
  consumeBrowserFocusRequest('page-1')
  consumeBrowserFocusRequest('page-folder')
  consumeBrowserFocusRequest('page-float')
})

describe('tryFocusActiveBrowserAddressBar', () => {
  it('claims focus for git worktrees, folder workspaces, and remote browser keyboard proxies', () => {
    const state = makeState()
    expect(tryFocusActiveBrowserAddressBar(state)).toBe(true)
    expect(consumeBrowserFocusRequest('page-1')).toBe('address-bar')

    const proxy = document.createElement('textarea')
    proxy.setAttribute('data-browser-keyboard-proxy', '')
    document.body.appendChild(proxy)
    proxy.focus()

    expect(tryFocusActiveBrowserAddressBar(state)).toBe(true)
    expect(consumeBrowserFocusRequest('page-1')).toBe('address-bar')

    const folderKey = folderWorkspaceKey('folder-1')
    const folderState = makeState({
      activeWorkspaceKey: folderKey,
      activeWorktreeId: null,
      activeGroupIdByWorktree: { [folderKey]: 'g-folder' },
      groupsByWorktree: {
        [folderKey]: [
          {
            id: 'g-folder',
            worktreeId: folderKey,
            activeTabId: 'tab-folder-browser',
            tabOrder: ['tab-folder-browser']
          }
        ]
      },
      unifiedTabsByWorktree: {
        [folderKey]: [
          makeTab('tab-folder-browser', 'bw-folder', 'g-folder', folderKey, 'browser', 0)
        ]
      },
      browserTabsByWorktree: {
        [folderKey]: [makeBrowserWorkspace('bw-folder', folderKey, 'page-folder')]
      },
      browserPagesByWorkspace: {
        'bw-folder': [
          makeBrowserPage('page-folder', { workspaceId: 'bw-folder', worktreeId: folderKey })
        ]
      }
    })
    expect(tryFocusActiveBrowserAddressBar(folderState)).toBe(true)
    expect(consumeBrowserFocusRequest('page-folder')).toBe('address-bar')
  })

  it('yields to right-sidebar toggle when another split, sidebar, modal, outside input, or doc preview owns focus', () => {
    const terminalSplitState = makeState({
      activeGroupIdByWorktree: { 'wt-1': 'g-term' },
      groupsByWorktree: {
        'wt-1': [
          { id: 'g-1', worktreeId: 'wt-1', activeTabId: 'tab-browser', tabOrder: ['tab-browser'] },
          { id: 'g-term', worktreeId: 'wt-1', activeTabId: 'tab-term', tabOrder: ['tab-term'] }
        ]
      },
      unifiedTabsByWorktree: {
        'wt-1': [
          makeTab('tab-browser', 'bw-1', 'g-1', 'wt-1', 'browser', 0),
          makeTab('tab-term', 'pty-1', 'g-term', 'wt-1', 'terminal', 1)
        ]
      }
    })
    expect(tryFocusActiveBrowserAddressBar(terminalSplitState)).toBe(false)
    expect(consumeBrowserFocusRequest('page-1')).toBeNull()

    const docPreviewState = makeState({
      browserPagesByWorkspace: {
        'bw-1': [
          makeBrowserPage('page-1', {
            docLocation: {
              kind: 'workspace-doc',
              filePath: '/tmp/readme.md',
              worktreeId: 'wt-1'
            }
          })
        ]
      }
    })
    expect(tryFocusActiveBrowserAddressBar(docPreviewState)).toBe(false)

    expect(tryFocusActiveBrowserAddressBar(makeState({ activeModal: 'add-repo' }))).toBe(false)

    const outsideInput = document.createElement('input')
    document.body.appendChild(outsideInput)
    outsideInput.focus()
    expect(tryFocusActiveBrowserAddressBar(makeState())).toBe(false)

    document.body.innerHTML = '<div data-right-sidebar-panel><button id="sb">Files</button></div>'
    const sidebarButton = document.getElementById('sb')
    sidebarButton?.focus()
    expect(tryFocusActiveBrowserAddressBar(makeState())).toBe(false)
  })

  it('targets the floating panel browser page when the floating workspace panel is focused', () => {
    document.body.innerHTML =
      '<div data-floating-terminal-panel="true"><div data-browser-chrome-address-slot><input id="float-url" /></div></div>'
    document.getElementById('float-url')?.focus()

    const state = makeState({
      activeGroupIdByWorktree: {
        'wt-1': 'g-1',
        [FLOATING_TERMINAL_WORKTREE_ID]: 'g-float'
      },
      groupsByWorktree: {
        'wt-1': [
          { id: 'g-1', worktreeId: 'wt-1', activeTabId: 'tab-browser', tabOrder: ['tab-browser'] }
        ],
        [FLOATING_TERMINAL_WORKTREE_ID]: [
          {
            id: 'g-float',
            worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
            activeTabId: 'tab-float',
            tabOrder: ['tab-float']
          }
        ]
      },
      unifiedTabsByWorktree: {
        'wt-1': [makeTab('tab-browser', 'bw-1', 'g-1', 'wt-1', 'browser', 0)],
        [FLOATING_TERMINAL_WORKTREE_ID]: [
          makeTab('tab-float', 'bw-float', 'g-float', FLOATING_TERMINAL_WORKTREE_ID, 'browser', 0)
        ]
      },
      browserTabsByWorktree: {
        'wt-1': [makeBrowserWorkspace('bw-1', 'wt-1', 'page-1')],
        [FLOATING_TERMINAL_WORKTREE_ID]: [
          makeBrowserWorkspace('bw-float', FLOATING_TERMINAL_WORKTREE_ID, 'page-float')
        ]
      },
      browserPagesByWorkspace: {
        'bw-1': [makeBrowserPage('page-1')],
        'bw-float': [
          makeBrowserPage('page-float', {
            workspaceId: 'bw-float',
            worktreeId: FLOATING_TERMINAL_WORKTREE_ID
          })
        ]
      }
    })

    expect(tryFocusActiveBrowserAddressBar(state)).toBe(true)
    expect(consumeBrowserFocusRequest('page-float')).toBe('address-bar')
    expect(consumeBrowserFocusRequest('page-1')).toBeNull()
  })
})
