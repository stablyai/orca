import { describe, expect, it } from 'vitest'
import type { BrowserWorkspace } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import type { Tab, TabGroup } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { createTestStore } from '../../testing/app-store-test-fixture'
import { showFramePatch } from './moved-tab-selection'

const WT = 'folder:bot-workspace'
const OTHER_WT = 'folder:other-workspace'

function makeTab(
  id: string,
  entityId: string,
  groupId: string,
  contentType: Tab['contentType'],
  worktreeId = WT
): Tab {
  return {
    id,
    entityId,
    groupId,
    worktreeId,
    contentType,
    label: id,
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 1
  }
}

function makeBrowserWorkspace(id: string, url: string, worktreeId = WT): BrowserWorkspace {
  return {
    id,
    worktreeId,
    url,
    title: id,
    loading: false,
    faviconUrl: null,
    canGoBack: false,
    canGoForward: false,
    loadError: null,
    createdAt: 1,
    activePageId: `${id}-page`,
    pageIds: [`${id}-page`]
  }
}

describe('showFramePatch global active surface sync', () => {
  it('restores global active surface to the surviving group active chat tab when a split browser group collapses', () => {
    const store = createTestStore()
    const chatTab = makeTab('tab-chat', 'chat-1', 'group-left', 'agent-session')
    const existingBrowser = makeTab('tab-browser-1', 'bw-1', 'group-left', 'browser')
    const splitBrowser = makeTab('tab-browser-2', 'bw-2', 'group-right', 'browser')
    const leftGroup: TabGroup = {
      id: 'group-left',
      worktreeId: WT,
      activeTabId: chatTab.id,
      tabOrder: [chatTab.id, existingBrowser.id],
      recentTabIds: [existingBrowser.id, chatTab.id]
    }
    const rightGroup: TabGroup = {
      id: 'group-right',
      worktreeId: WT,
      activeTabId: splitBrowser.id,
      tabOrder: [splitBrowser.id],
      recentTabIds: [splitBrowser.id]
    }
    const bw1 = makeBrowserWorkspace('bw-1', 'file:///new-connectors.html')
    const bw2 = makeBrowserWorkspace('bw-2', 'file:///look-around.html')

    store.setState({
      activeWorktreeId: WT,
      activeGroupIdByWorktree: { [WT]: rightGroup.id },
      groupsByWorktree: { [WT]: [leftGroup, rightGroup] },
      layoutByWorktree: {
        [WT]: {
          type: 'split',
          direction: 'horizontal',
          first: { type: 'leaf', groupId: leftGroup.id },
          second: { type: 'leaf', groupId: rightGroup.id }
        }
      },
      unifiedTabsByWorktree: { [WT]: [chatTab, existingBrowser, splitBrowser] },
      browserTabsByWorktree: { [WT]: [bw1, bw2] },
      activeBrowserTabId: bw2.id,
      activeBrowserTabIdByWorktree: { [WT]: bw2.id },
      activeTabType: 'browser',
      activeTabTypeByWorktree: { [WT]: 'browser' }
    })

    // Frame from main after closing splitBrowser: rightGroup collapses, leftGroup becomes active with chatTab.
    showFramePatch(
      store,
      {
        activeGroupIdByWorktree: { [WT]: leftGroup.id },
        groupsByWorktree: { [WT]: [leftGroup] },
        layoutByWorktree: { [WT]: { type: 'leaf', groupId: leftGroup.id } },
        unifiedTabsByWorktree: { [WT]: [chatTab, existingBrowser] },
        browserTabsByWorktree: { [WT]: [bw1] },
        activeBrowserTabIdByWorktree: { [WT]: bw1.id },
        activeTabTypeByWorktree: { [WT]: 'browser' }
      },
      [WT]
    )

    const after = store.getState()
    expect(after.activeGroupIdByWorktree[WT]).toBe(leftGroup.id)
    expect(after.groupsByWorktree[WT]?.[0]?.activeTabId).toBe(chatTab.id)
    expect(after.activeTabType).toBe('agent-session')
    expect(after.activeBrowserTabId).toBe(bw1.id)
  })

  it('syncs global active surface when closing the active browser tab in the same group returns to a chat tab', () => {
    const store = createTestStore()
    const chatTab = makeTab('tab-chat', 'chat-1', 'group-1', 'agent-session')
    const existingBrowser = makeTab('tab-browser-1', 'bw-1', 'group-1', 'browser')
    const closedBrowser = makeTab('tab-browser-2', 'bw-2', 'group-1', 'browser')
    const bw1 = makeBrowserWorkspace('bw-1', 'file:///new-connectors.html')
    const bw2 = makeBrowserWorkspace('bw-2', 'file:///look-around.html')

    store.setState({
      activeWorktreeId: WT,
      activeGroupIdByWorktree: { [WT]: 'group-1' },
      groupsByWorktree: {
        [WT]: [
          {
            id: 'group-1',
            worktreeId: WT,
            activeTabId: closedBrowser.id,
            tabOrder: [chatTab.id, existingBrowser.id, closedBrowser.id],
            recentTabIds: [existingBrowser.id, chatTab.id, closedBrowser.id]
          }
        ]
      },
      layoutByWorktree: { [WT]: { type: 'leaf', groupId: 'group-1' } },
      unifiedTabsByWorktree: { [WT]: [chatTab, existingBrowser, closedBrowser] },
      browserTabsByWorktree: { [WT]: [bw1, bw2] },
      activeBrowserTabId: bw2.id,
      activeBrowserTabIdByWorktree: { [WT]: bw2.id },
      activeTabType: 'browser',
      activeTabTypeByWorktree: { [WT]: 'browser' }
    })

    showFramePatch(
      store,
      {
        groupsByWorktree: {
          [WT]: [
            {
              id: 'group-1',
              worktreeId: WT,
              activeTabId: chatTab.id,
              tabOrder: [chatTab.id, existingBrowser.id],
              recentTabIds: [existingBrowser.id, chatTab.id]
            }
          ]
        },
        unifiedTabsByWorktree: { [WT]: [chatTab, existingBrowser] },
        browserTabsByWorktree: { [WT]: [bw1] },
        activeBrowserTabIdByWorktree: { [WT]: bw1.id },
        activeTabTypeByWorktree: { [WT]: 'browser' }
      },
      [WT]
    )

    const after = store.getState()
    expect(after.activeTabType).toBe('agent-session')
    expect(after.activeBrowserTabId).toBe(bw1.id)
  })

  it('leaves global active surface untouched when active group and tab are unchanged or the frame targets another workspace', () => {
    const store = createTestStore()
    const terminalTab = makeTab('tab-term', 'term-1', 'group-1', 'terminal')
    const otherChat = makeTab('other-chat', 'chat-2', 'other-left', 'agent-session', OTHER_WT)
    const otherBrowser = makeTab('other-bw', 'bw-other', 'other-right', 'browser', OTHER_WT)

    store.setState({
      activeWorktreeId: WT,
      activeGroupIdByWorktree: { [WT]: 'group-1', [OTHER_WT]: 'other-right' },
      groupsByWorktree: {
        [WT]: [
          { id: 'group-1', worktreeId: WT, activeTabId: terminalTab.id, tabOrder: [terminalTab.id] }
        ],
        [OTHER_WT]: [
          {
            id: 'other-left',
            worktreeId: OTHER_WT,
            activeTabId: otherChat.id,
            tabOrder: [otherChat.id]
          },
          {
            id: 'other-right',
            worktreeId: OTHER_WT,
            activeTabId: otherBrowser.id,
            tabOrder: [otherBrowser.id]
          }
        ]
      },
      unifiedTabsByWorktree: { [WT]: [terminalTab], [OTHER_WT]: [otherChat, otherBrowser] },
      activeTabType: 'editor',
      activeFileId: 'pending-file'
    })

    // Unrelated group update in the active workspace where active group/tab did not change.
    showFramePatch(
      store,
      {
        groupsByWorktree: {
          ...store.getState().groupsByWorktree,
          [WT]: [
            {
              id: 'group-1',
              worktreeId: WT,
              activeTabId: terminalTab.id,
              tabOrder: [terminalTab.id]
            }
          ]
        }
      },
      [WT]
    )
    expect(store.getState().activeTabType).toBe('editor')
    expect(store.getState().activeFileId).toBe('pending-file')

    // Split collapse in a non-active workspace must not affect global selection.
    showFramePatch(
      store,
      {
        activeGroupIdByWorktree: {
          ...store.getState().activeGroupIdByWorktree,
          [OTHER_WT]: 'other-left'
        },
        groupsByWorktree: {
          ...store.getState().groupsByWorktree,
          [OTHER_WT]: [
            {
              id: 'other-left',
              worktreeId: OTHER_WT,
              activeTabId: otherChat.id,
              tabOrder: [otherChat.id]
            }
          ]
        },
        unifiedTabsByWorktree: {
          ...store.getState().unifiedTabsByWorktree,
          [OTHER_WT]: [otherChat]
        }
      },
      [OTHER_WT]
    )
    expect(store.getState().activeTabType).toBe('editor')
    expect(store.getState().activeFileId).toBe('pending-file')
  })
})
