// Perf contract (PR #69961, STA-29752): closing a paired desktop browser/HTML tab must not scan
// every cached workspace or run O(T^2) tab/group searches inside split-shared workspaces.

import { describe, expect, it, vi } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import type { WorkspaceShare } from '../../../shared/window-ownership/window-group-claims'
import type {
  PublishedBrowserTab,
  PublishedTab,
  PublishedWorkspaceLayout
} from '../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { RemoteServerLayoutCache } from './remote-server-layout-cache'
import { applyRemoteDesktopOverlayPatch } from './remote-server-overlay-drafts'
import { RemoteServerPureClientPartitions } from './remote-server-pure-client-partitions'

const ENV = 'env-perf-1'
const HOST_ID = toRuntimeExecutionHostId(ENV)
const SPLIT_WS = 'repo::/split-ws'

function makeBrowserTab(id: string, desktopOnly: boolean): PublishedBrowserTab {
  return {
    id,
    sessionProfileId: null,
    pageIds: [`page-${id}`],
    createdAt: 1,
    ...(desktopOnly
      ? { clientHost: { browserHostClientId: 'host-a', desktopOnly: true, savedAt: 1 } }
      : {})
  }
}

function makeBrowserTabRow(id: string, entityId: string): PublishedTab {
  return {
    id,
    kind: 'browser',
    entityId,
    executionHostId: 'local',
    createdAt: 1,
    customTitle: null,
    color: null
  }
}

function makePage(worktreeId: string, browserTabId: string) {
  return {
    id: `page-${browserTabId}`,
    workspaceId: browserTabId,
    worktreeId,
    url: 'about:blank',
    title: 'report.html',
    loading: false,
    faviconUrl: null,
    canGoBack: false,
    canGoForward: false,
    loadError: null,
    createdAt: 1,
    browserRuntimeEnvironmentId: null
  }
}

function makeSplitWorkspace(
  worktreeId: string,
  desktopTabCount: number,
  otherTabCount: number,
  onTabRead: () => void,
  onGroupTabRead: () => void
): PublishedWorkspaceLayout {
  const g1TabIds: string[] = []
  const g2TabIds: string[] = []
  const tabs: PublishedTab[] = []
  const browserTabs: PublishedBrowserTab[] = []

  for (let i = 0; i < desktopTabCount; i++) {
    const brId = `br-split-${i}`
    const tabId = `tab-split-${i}`
    browserTabs.push(makeBrowserTab(brId, true))
    tabs.push(makeBrowserTabRow(tabId, brId))
    if (i < desktopTabCount / 2) {
      g1TabIds.push(tabId)
    } else {
      g2TabIds.push(tabId)
    }
  }
  for (let i = 0; i < otherTabCount; i++) {
    const tabId = `tab-other-${i}`
    tabs.push({
      id: tabId,
      kind: 'editor',
      entityId: `file-${i}`,
      executionHostId: 'local',
      createdAt: 1,
      customTitle: null,
      color: null
    })
    g1TabIds.push(tabId)
  }

  const countedArray = <T>(items: T[], onIndexRead: () => void): T[] =>
    new Proxy(items, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && /^\d+$/.test(prop)) {
          onIndexRead()
        }
        return Reflect.get(target, prop, receiver)
      }
    })

  return {
    worktreeId,
    groups: [
      { id: 'g-1', tabIds: countedArray(g1TabIds, onGroupTabRead) },
      { id: 'g-2', tabIds: countedArray(g2TabIds, onGroupTabRead) }
    ],
    tabs: countedArray(tabs, onTabRead),
    editorFiles: [],
    browserTabs
  }
}

function makeSimpleWorkspace(worktreeId: string, brId: string): PublishedWorkspaceLayout {
  const tabId = `tab-${brId}`
  return {
    worktreeId,
    groups: [{ id: 'g-1', tabIds: [tabId] }],
    tabs: [makeBrowserTabRow(tabId, brId)],
    editorFiles: [],
    browserTabs: [makeBrowserTab(brId, true)]
  }
}

describe('remote-server-overlay-drafts scale contract (STA-29752)', () => {
  it('checks only the affected workspace and avoids O(T^2) group/tab scans across 200+ cached workspaces', () => {
    const UNRELATED_WORKSPACES = 200
    const SPLIT_DESKTOP_TABS = 60
    const SPLIT_OTHER_TABS = 40
    const SPLIT_TOTAL_TABS = SPLIT_DESKTOP_TABS + SPLIT_OTHER_TABS

    let tabReads = 0
    let groupTabReads = 0
    const cache = new RemoteServerLayoutCache(ENV)
    const workspaces = [
      {
        key: SPLIT_WS,
        layout: makeSplitWorkspace(
          SPLIT_WS,
          SPLIT_DESKTOP_TABS,
          SPLIT_OTHER_TABS,
          () => tabReads++,
          () => groupTabReads++
        )
      }
    ]
    for (let i = 0; i < UNRELATED_WORKSPACES; i++) {
      const key = `repo::/ws-${i}`
      workspaces.push({ key, layout: makeSimpleWorkspace(key, `br-ws-${i}`) })
    }
    cache.applyFrame({ type: 'snapshot', epoch: 'ep-1', seq: 1, workspaces })

    const partitions = new RemoteServerPureClientPartitions()
    partitions.onPureClientActivated(ENV)
    partitions.applyDesktopOverlayPatch(ENV, MAIN_WINDOW_KEY, {
      browserPagesSet: {
        'br-ws-0': [makePage('repo::/ws-0', 'br-ws-0')],
        'br-split-0': [makePage(SPLIT_WS, 'br-split-0')],
        'br-split-30': [makePage(SPLIT_WS, 'br-split-30')],
        'br-split-31': [makePage(SPLIT_WS, 'br-split-31')],
        'br-gone': [makePage('repo::/ws-0', 'br-gone')]
      },
      browserTabMetaSet: {
        'br-ws-0': { sessionPartition: 'p-0' },
        'br-split-0': { sessionPartition: 'p-split-0' },
        'br-split-30': { sessionPartition: 'p-split-30' },
        'br-split-31': { sessionPartition: 'p-split-31' },
        'br-gone': { sessionPartition: 'p-gone' }
      }
    })

    const splitIdentity = workspaceIdentityOf(HOST_ID, SPLIT_WS)
    const shareCalls: WorkspaceIdentity[] = []
    const shareForWindow = (_windowKey: string, ws: WorkspaceIdentity): WorkspaceShare => {
      shareCalls.push(ws)
      if (ws === splitIdentity) {
        return { kind: 'groups', groupIds: new Set(['g-1']) }
      }
      return { kind: 'all' }
    }
    const layouts = {
      cacheFor: (envId: string) => (envId === ENV ? cache : undefined),
      shareForWindow,
      partitions
    }

    const keysSpy = vi.spyOn(cache, 'keys')
    const getSpy = vi.spyOn(cache, 'get')
    const snapshotSpy = vi.spyOn(cache, 'snapshot')

    // 1. Closing a tab already removed from the server layout touches 0 workspaces and 0 tabs.
    tabReads = 0
    groupTabReads = 0
    shareCalls.length = 0
    applyRemoteDesktopOverlayPatch(layouts, ENV, MAIN_WINDOW_KEY, {
      browserPagesRemove: ['br-gone'],
      browserTabMetaRemove: ['br-gone']
    })
    expect(keysSpy).toHaveBeenCalledTimes(0)
    expect(getSpy).toHaveBeenCalledTimes(0)
    expect(snapshotSpy).toHaveBeenCalledTimes(0)
    expect(shareCalls).toEqual([])
    expect({ tabReads, groupTabReads }).toEqual({ tabReads: 0, groupTabReads: 0 })
    expect(partitions.readDesktopOverlay(ENV)?.browserPagesByWorkspace?.['br-gone']).toBeUndefined()

    // 2. Closing a tab in a single-window workspace checks only that workspace (never the other 200).
    applyRemoteDesktopOverlayPatch(layouts, ENV, MAIN_WINDOW_KEY, {
      browserPagesRemove: ['br-ws-0'],
      browserTabMetaRemove: ['br-ws-0']
    })
    expect(keysSpy).toHaveBeenCalledTimes(0)
    expect(getSpy).toHaveBeenCalledTimes(0)
    expect(snapshotSpy).toHaveBeenCalledTimes(0)
    expect(shareCalls).toEqual([workspaceIdentityOf(HOST_ID, 'repo::/ws-0')])
    expect({ tabReads, groupTabReads }).toEqual({ tabReads: 0, groupTabReads: 0 })
    expect(partitions.readDesktopOverlay(ENV)?.browserPagesByWorkspace?.['br-ws-0']).toBeUndefined()

    // 3. Closing/popping out a tab in the 100-tab split-shared workspace checks only SPLIT_WS
    // and builds its group index in a single O(T) pass (never O(T^2)).
    shareCalls.length = 0
    applyRemoteDesktopOverlayPatch(layouts, ENV, MAIN_WINDOW_KEY, {
      browserPagesRemove: ['br-split-30'],
      browserTabMetaRemove: ['br-split-30']
    })
    expect(keysSpy).toHaveBeenCalledTimes(0)
    expect(snapshotSpy).toHaveBeenCalledTimes(0)
    expect(shareCalls).toEqual([splitIdentity])
    expect(tabReads).toBe(SPLIT_TOTAL_TABS)
    expect(groupTabReads).toBe(SPLIT_TOTAL_TABS)
    // br-split-30 is in g-2 (outside main's share), so it is preserved in the overlay.
    expect(partitions.readDesktopOverlay(ENV)?.browserPagesByWorkspace?.['br-split-30']).toEqual([
      makePage(SPLIT_WS, 'br-split-30')
    ])

    // 4. Subsequent closes against the unchanged split workspace hit the cached group index in O(1).
    tabReads = 0
    groupTabReads = 0
    shareCalls.length = 0
    applyRemoteDesktopOverlayPatch(layouts, ENV, MAIN_WINDOW_KEY, {
      browserPagesRemove: ['br-split-0', 'br-split-31'],
      browserTabMetaRemove: ['br-split-0', 'br-split-31']
    })
    expect(keysSpy).toHaveBeenCalledTimes(0)
    expect(snapshotSpy).toHaveBeenCalledTimes(0)
    expect(shareCalls).toEqual([splitIdentity])
    expect({ tabReads, groupTabReads }).toEqual({ tabReads: 0, groupTabReads: 0 })
    // br-split-0 is in g-1 (owned by main) -> removed; br-split-31 is in g-2 -> preserved.
    expect(
      partitions.readDesktopOverlay(ENV)?.browserPagesByWorkspace?.['br-split-0']
    ).toBeUndefined()
    expect(partitions.readDesktopOverlay(ENV)?.browserPagesByWorkspace?.['br-split-31']).toEqual([
      makePage(SPLIT_WS, 'br-split-31')
    ])

    partitions.dispose()
  })
})
