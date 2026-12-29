import { describe, expect, it } from 'vitest'
import type { BrowserWorkspace } from '#shared/browser/workspaces/browser-workspace-types'
import { getDefaultWorkspaceSession } from '#shared/orca-profiles/constants'
import type { Tab, TabGroup } from '#shared/workspace-layout/tab-groups/tab-types'
import { dedupeWorkspaceSessionBrowserWorkspaces } from '#shared/workspace-session/workspace-session-browser-dedupe'
import type {
  PersistedBrowserPage,
  WorkspaceSessionState
} from '#shared/workspace-session/workspace-session-state-types'
import { parseWorkspaceSessionsByHostId } from './workspace-session-partitions'

const WT = 'folder:555ad402-d19d-41c0-8bd5-f440de57d16b'
const ENV = '359e6958-062e-434e-ac1b-9f7932b2cea4'
const HOST_ID = `runtime:${ENV}` as const
const GROUP = 'group-1'
const TERM_TAB = 'term-tab-1'
const PAGE_ID = '2b776fdd'
const STALE_WORKSPACE_ID = 'ce5e4d02'
const STALE_UNIFIED_TAB_ID = '96414e27'
const NOW = 1_796_264_232_023

function makeOldDuplicatedSession(
  activeTabId: string = STALE_UNIFIED_TAB_ID,
  activeBrowserTabId: string = STALE_WORKSPACE_ID,
  tabOrder: string[] = [TERM_TAB, PAGE_ID, STALE_UNIFIED_TAB_ID]
): WorkspaceSessionState {
  const defaults = getDefaultWorkspaceSession()
  const hostPage = {
    id: PAGE_ID,
    workspaceId: PAGE_ID,
    worktreeId: WT,
    url: 'https://www.bing.com/search?q=test',
    title: 'Search - Microsoft Bing',
    loading: false,
    faviconUrl: null,
    canGoBack: false,
    canGoForward: false,
    loadError: null,
    createdAt: NOW + 1000,
    browserRuntimeEnvironmentId: ENV,
    remoteBrowserPageId: PAGE_ID,
    remoteBrowserPageClientHosted: true
  }
  const stalePage = {
    ...hostPage,
    workspaceId: STALE_WORKSPACE_ID,
    createdAt: NOW
  }
  return {
    ...defaults,
    browserTabsByWorktree: {
      [WT]: [
        { ...hostPage, id: PAGE_ID, activePageId: PAGE_ID, pageIds: [PAGE_ID] },
        { ...stalePage, id: STALE_WORKSPACE_ID, activePageId: PAGE_ID, pageIds: [PAGE_ID] }
      ]
    },
    browserPagesByWorkspace: {
      [PAGE_ID]: [hostPage],
      [STALE_WORKSPACE_ID]: [stalePage]
    },
    activeBrowserTabIdByWorktree: { [WT]: activeBrowserTabId },
    unifiedTabs: {
      [WT]: [
        {
          id: TERM_TAB,
          entityId: TERM_TAB,
          groupId: GROUP,
          worktreeId: WT,
          contentType: 'terminal',
          label: 'Shell',
          customLabel: null,
          color: null,
          sortOrder: 0,
          createdAt: NOW - 1000
        },
        {
          id: PAGE_ID,
          entityId: PAGE_ID,
          groupId: GROUP,
          worktreeId: WT,
          executionHostId: HOST_ID,
          contentType: 'browser',
          label: 'Search - Microsoft Bing',
          customLabel: null,
          color: null,
          sortOrder: 4,
          createdAt: NOW + 1000
        },
        {
          id: STALE_UNIFIED_TAB_ID,
          entityId: STALE_WORKSPACE_ID,
          groupId: GROUP,
          worktreeId: WT,
          executionHostId: HOST_ID,
          contentType: 'browser',
          label: 'Search - Microsoft Bing',
          customLabel: null,
          color: null,
          sortOrder: 5,
          createdAt: NOW
        }
      ]
    },
    tabGroups: {
      [WT]: [
        {
          id: GROUP,
          worktreeId: WT,
          activeTabId,
          tabOrder,
          recentTabIds: [STALE_UNIFIED_TAB_ID, PAGE_ID, TERM_TAB]
        }
      ]
    },
    tabGroupLayouts: { [WT]: { type: 'leaf', groupId: GROUP } },
    activeGroupIdByWorktree: { [WT]: GROUP }
  }
}

describe('saved workspace session browser deduplication on load', () => {
  it('collapses two saved rows for one page in a remote host partition into one tab on load', () => {
    const defaults = getDefaultWorkspaceSession()
    const rawHostSessions = {
      [HOST_ID]: makeOldDuplicatedSession()
    }

    const { partitions, repaired } = parseWorkspaceSessionsByHostId(
      rawHostSessions,
      defaults,
      defaults
    )

    expect(repaired).toBe(true)
    const loaded = partitions[HOST_ID]!
    expect(loaded.browserTabsByWorktree?.[WT]?.map((workspace) => workspace.id)).toEqual([PAGE_ID])
    expect(Object.keys(loaded.browserPagesByWorkspace ?? {})).toEqual([PAGE_ID])
    expect(loaded.activeBrowserTabIdByWorktree?.[WT]).toBe(PAGE_ID)
    expect(
      loaded.unifiedTabs?.[WT]
        ?.filter((tab) => tab.contentType === 'browser')
        .map((tab) => [tab.id, tab.entityId])
    ).toEqual([[PAGE_ID, PAGE_ID]])
    expect(loaded.tabGroups?.[WT]?.[0]).toMatchObject({
      activeTabId: PAGE_ID,
      tabOrder: [TERM_TAB, PAGE_ID],
      recentTabIds: [PAGE_ID, TERM_TAB]
    })
  })

  it('drops only the lost preview and keeps ordinary blanks and previews navigated to a site', () => {
    const session = makeOldDuplicatedSession()
    const preview = 'ephemeral-4bbbe672-142c-41b8-ac04-45989e435110'
    const navigated = 'ephemeral-70be6c83-3f90-4ef3-b657-08070a22c6c0'
    const page = session.browserPagesByWorkspace![PAGE_ID]![0]!
    const blank = { ...page, url: 'about:blank' }
    const scratch = {
      ...blank,
      id: preview,
      workspaceId: STALE_WORKSPACE_ID,
      remoteBrowserPageId: preview
    }
    const site = { ...page, id: navigated, workspaceId: navigated, remoteBrowserPageId: navigated }
    session.browserPagesByWorkspace = {
      [PAGE_ID]: [blank],
      [STALE_WORKSPACE_ID]: [scratch],
      [navigated]: [site]
    }
    session.browserTabsByWorktree = {
      [WT]: [blank, scratch, site].map((entry) => ({
        ...entry,
        id: entry.workspaceId,
        activePageId: entry.id,
        pageIds: [entry.id]
      }))
    }

    const { partitions, repaired } = parseWorkspaceSessionsByHostId(
      { [HOST_ID]: session },
      getDefaultWorkspaceSession()
    )
    const restored = partitions[HOST_ID]!
    expect(repaired).toBe(true)
    expect(restored.browserTabsByWorktree?.[WT]?.map((tab) => tab.id)).toEqual([PAGE_ID, navigated])
    expect(Object.keys(restored.browserPagesByWorkspace!)).toEqual([PAGE_ID, navigated])
    expect(restored.activeBrowserTabIdByWorktree?.[WT]).toBe(PAGE_ID)
    expect(restored.tabGroups?.[WT]?.[0]).toMatchObject({
      activeTabId: TERM_TAB,
      tabOrder: [TERM_TAB, PAGE_ID],
      recentTabIds: [PAGE_ID, TERM_TAB]
    })
  })

  it('is idempotent and never drops a unique page record across 4,000 fuzzed sessions including record-less rows', () => {
    let seed = 0x51a7_c0de
    const nextInt = (max: number): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return seed % max
    }
    const pagePool = ['p0', 'p1', 'p2', 'p3', 'p4']
    const defaults = getDefaultWorkspaceSession()

    for (let trial = 0; trial < 4_000; trial++) {
      const wsCount = 1 + nextInt(5)
      const workspaces: BrowserWorkspace[] = []
      const pagesByWorkspace: Record<string, PersistedBrowserPage[]> = {}
      const unifiedTabs: Tab[] = []
      const groupOrders: [string[], string[]] = [[], []]
      const expectedPageIds = new Set<string>()

      for (let i = 0; i < wsCount; i++) {
        const wsId = nextInt(4) === 0 ? pagePool[nextInt(pagePool.length)]! : `ws-${i}`
        if (workspaces.some((ws) => ws.id === wsId)) {
          continue
        }
        const pageCount = 1 + nextInt(3)
        const picked = new Set<string>()
        for (let j = 0; j < pageCount; j++) {
          picked.add(pagePool[nextInt(pagePool.length)]!)
        }
        const pageIds = [...picked]
        const hasRecords = nextInt(4) !== 0
        const hasEnv = nextInt(2) === 0
        workspaces.push({
          id: wsId,
          worktreeId: WT,
          url: 'https://example.com/',
          title: wsId,
          loading: false,
          faviconUrl: null,
          canGoBack: false,
          canGoForward: false,
          loadError: null,
          createdAt: NOW + i,
          activePageId: pageIds[0]!,
          pageIds
        })
        if (hasRecords) {
          pagesByWorkspace[wsId] = pageIds.map((pageId, idx) => {
            expectedPageIds.add(pageId)
            return {
              id: pageId,
              workspaceId: wsId,
              worktreeId: WT,
              url: 'https://example.com/',
              title: pageId,
              loading: false,
              faviconUrl: null,
              canGoBack: false,
              canGoForward: false,
              loadError: null,
              createdAt: NOW + i * 10 + idx,
              ...(hasEnv ? { browserRuntimeEnvironmentId: ENV, remoteBrowserPageId: pageId } : {})
            }
          })
        }
        const tabId = `tab-${wsId}`
        const groupIdx = nextInt(2)
        unifiedTabs.push({
          id: tabId,
          entityId: wsId,
          groupId: groupIdx === 0 ? GROUP : 'group-2',
          worktreeId: WT,
          contentType: 'browser',
          label: wsId,
          customLabel: null,
          color: null,
          sortOrder: i,
          createdAt: NOW + i
        })
        groupOrders[groupIdx]!.push(tabId)
      }

      const tabGroups: TabGroup[] = groupOrders.flatMap((order, idx) =>
        order.length > 0
          ? [
              {
                id: idx === 0 ? GROUP : 'group-2',
                worktreeId: WT,
                activeTabId: order[nextInt(order.length)]!,
                tabOrder: order,
                recentTabIds: [...order]
              }
            ]
          : []
      )
      const session: WorkspaceSessionState = {
        ...defaults,
        browserTabsByWorktree: { [WT]: workspaces },
        browserPagesByWorkspace: pagesByWorkspace,
        activeBrowserTabIdByWorktree: {
          [WT]: workspaces[nextInt(workspaces.length)]?.id ?? null
        },
        unifiedTabs: { [WT]: unifiedTabs },
        tabGroups: { [WT]: tabGroups },
        activeGroupIdByWorktree:
          tabGroups.length > 0 ? { [WT]: tabGroups[nextInt(tabGroups.length)]!.id } : {}
      }

      const once = dedupeWorkspaceSessionBrowserWorkspaces(session)
      const twice = dedupeWorkspaceSessionBrowserWorkspaces(once)
      expect(twice).toBe(once)

      const survivingWsIds = new Set((once.browserTabsByWorktree?.[WT] ?? []).map((ws) => ws.id))
      const survivingPageIds = new Set<string>()
      for (const wsId of survivingWsIds) {
        for (const page of once.browserPagesByWorkspace?.[wsId] ?? []) {
          survivingPageIds.add(page.id)
        }
      }
      expect(survivingPageIds).toEqual(expectedPageIds)

      const activeBrowser = once.activeBrowserTabIdByWorktree?.[WT]
      if (activeBrowser) {
        expect(survivingWsIds.has(activeBrowser)).toBe(true)
      }
      const survivingTabIds = new Set(
        (once.unifiedTabs?.[WT] ?? []).map((tab) => {
          expect(survivingWsIds.has(tab.entityId)).toBe(true)
          return tab.id
        })
      )
      for (const group of once.tabGroups?.[WT] ?? []) {
        for (const tabId of group.tabOrder) {
          expect(survivingTabIds.has(tabId)).toBe(true)
        }
        if (group.activeTabId) {
          expect(group.tabOrder.includes(group.activeTabId)).toBe(true)
        }
      }
    }
  })
})
