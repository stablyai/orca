import { describe, expect, it } from 'vitest'

import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { applyBrowserSessionTabSelection } from './browser-session-tab-selection-snapshot'

function createSnapshot(
  tabGroups: NonNullable<RuntimeMobileSessionTabsSnapshot['tabGroups']>
): RuntimeMobileSessionTabsSnapshot {
  return {
    worktree: '/repo/worktree',
    publicationEpoch: 'epoch-1',
    snapshotVersion: 1,
    activeGroupId: tabGroups[0]?.id ?? null,
    activeTabId: 'source-tab',
    activeTabType: 'browser',
    tabGroups,
    tabs: [
      {
        id: 'source-tab',
        type: 'browser',
        title: 'Source',
        url: 'https://example.com',
        browserWorkspaceId: 'source-tab',
        browserPageId: 'source-page',
        loading: false,
        canGoBack: false,
        canGoForward: false,
        isActive: true
      },
      {
        id: 'linked-tab',
        type: 'browser',
        title: 'Linked',
        url: 'https://example.com/linked',
        browserWorkspaceId: 'linked-tab',
        browserPageId: 'linked-page',
        loading: false,
        canGoBack: false,
        canGoForward: false,
        isActive: false
      },
      {
        id: 'trailing-tab',
        type: 'browser',
        title: 'Trailing',
        url: 'https://example.com/trailing',
        browserWorkspaceId: 'trailing-tab',
        browserPageId: 'trailing-page',
        loading: false,
        canGoBack: false,
        canGoForward: false,
        isActive: false
      }
    ]
  }
}

describe('applyBrowserSessionTabSelection', () => {
  it('preserves anchored position when the tab already belongs to targetGroupId', () => {
    const snapshot = createSnapshot([
      {
        id: 'group-main',
        activeTabId: null,
        tabOrder: []
      },
      {
        id: 'group-detached',
        activeTabId: 'source-tab',
        tabOrder: ['source-tab', 'linked-tab', 'trailing-tab']
      }
    ])

    const result = applyBrowserSessionTabSelection({
      snapshot,
      tabId: 'linked-tab',
      targetGroupId: 'group-detached',
      focusesHost: true
    })

    expect(result.placedInTargetGroup).toBe(true)
    expect(result.groups.find((group) => group.id === 'group-detached')).toMatchObject({
      activeTabId: 'linked-tab',
      tabOrder: ['source-tab', 'linked-tab', 'trailing-tab']
    })
    expect(result.snapshot.activeGroupId).toBe('group-detached')
    expect(result.snapshot.activeTabId).toBe('linked-tab')
  })

  it('moves a tab from another group and appends it to targetGroupId', () => {
    const snapshot = createSnapshot([
      {
        id: 'group-main',
        activeTabId: 'linked-tab',
        tabOrder: ['linked-tab']
      },
      {
        id: 'group-detached',
        activeTabId: 'source-tab',
        tabOrder: ['source-tab', 'trailing-tab']
      }
    ])

    const result = applyBrowserSessionTabSelection({
      snapshot,
      tabId: 'linked-tab',
      targetGroupId: 'group-detached',
      focusesHost: false
    })

    expect(result.placedInTargetGroup).toBe(true)
    expect(result.groups.find((group) => group.id === 'group-main')?.tabOrder).toEqual([])
    expect(result.groups.find((group) => group.id === 'group-detached')).toMatchObject({
      activeTabId: 'source-tab',
      tabOrder: ['source-tab', 'trailing-tab', 'linked-tab']
    })
  })
})
