import { beforeEach, describe, expect, it } from 'vitest'
import type { BrowserPage } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import type { RuntimeMobileSessionTabsResult } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { applyWebSessionTabsSnapshot } from '../snapshots/snapshot-api'
import { recordWebSessionFocusIntent } from '../navigation/web-session-focus-intent'
import {
  ENV,
  NOW,
  WT,
  makeSnapshot,
  makeState,
  resetWebSessionTabsSyncTestState
} from '../testing/web-session-tabs-sync.test-fixture'

const OLD_ENV = 'web-env-old'
const GROUP = 'group-1'
const TERM_TAB = 'term-tab-1'
const PAGE_ID = '2b776fdd'
const STALE_WORKSPACE_ID = 'ce5e4d02'
const STALE_UNIFIED_TAB_ID = '96414e27'
const LOCAL_PAGE_ID = 'local-only-page'
const LOCAL_WORKSPACE_ID = 'local-only-workspace'
const LOCAL_UNIFIED_TAB_ID = 'local-only-tab'

function makeBrowserPage(overrides: Partial<BrowserPage> = {}): BrowserPage {
  return {
    id: PAGE_ID,
    workspaceId: PAGE_ID,
    worktreeId: WT,
    url: 'https://example.com/search',
    title: 'Search',
    loading: false,
    faviconUrl: null,
    canGoBack: false,
    canGoForward: false,
    loadError: null,
    createdAt: NOW,
    browserRuntimeEnvironmentId: ENV,
    remoteBrowserPageId: PAGE_ID,
    ...overrides
  }
}

function makeHostBrowserTab(
  overrides: Partial<
    Extract<RuntimeMobileSessionTabsResult['tabs'][number], { type: 'browser' }>
  > = {}
): Extract<RuntimeMobileSessionTabsResult['tabs'][number], { type: 'browser' }> {
  return {
    type: 'browser',
    id: PAGE_ID,
    title: 'Search',
    browserWorkspaceId: PAGE_ID,
    browserPageId: PAGE_ID,
    url: 'https://example.com/search',
    loading: false,
    canGoBack: false,
    canGoForward: false,
    isActive: true,
    ...overrides
  }
}

function makeDuplicateState(activeUnifiedTabId: string, tabOrder: string[]) {
  const hostPage = makeBrowserPage({ id: PAGE_ID, workspaceId: PAGE_ID, createdAt: NOW + 10 })
  const stalePage = makeBrowserPage({
    id: PAGE_ID,
    workspaceId: STALE_WORKSPACE_ID,
    createdAt: NOW
  })
  return makeState({
    browserTabsByWorktree: {
      [WT]: [
        // Stale row listed first to verify preferredWorkspaceId deterministically picks the host-named row.
        { ...stalePage, id: STALE_WORKSPACE_ID, activePageId: PAGE_ID, pageIds: [PAGE_ID] },
        { ...hostPage, id: PAGE_ID, activePageId: PAGE_ID, pageIds: [PAGE_ID] }
      ]
    },
    browserPagesByWorkspace: {
      [PAGE_ID]: [hostPage],
      [STALE_WORKSPACE_ID]: [stalePage]
    },
    remoteBrowserPageHandlesByPageId: {
      [PAGE_ID]: { environmentId: ENV, remotePageId: PAGE_ID }
    },
    unifiedTabsByWorktree: {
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
          createdAt: NOW - 10
        },
        {
          id: PAGE_ID,
          entityId: PAGE_ID,
          groupId: GROUP,
          worktreeId: WT,
          contentType: 'browser',
          label: 'Search',
          customLabel: null,
          color: null,
          sortOrder: 4,
          createdAt: NOW + 10
        },
        {
          id: STALE_UNIFIED_TAB_ID,
          entityId: STALE_WORKSPACE_ID,
          groupId: GROUP,
          worktreeId: WT,
          contentType: 'browser',
          label: 'Search',
          customLabel: null,
          color: null,
          sortOrder: 5,
          createdAt: NOW
        }
      ]
    },
    groupsByWorktree: {
      [WT]: [
        {
          id: GROUP,
          worktreeId: WT,
          activeTabId: activeUnifiedTabId,
          tabOrder,
          recentTabIds: [activeUnifiedTabId]
        }
      ]
    },
    tabBarOrderByWorktree: { [WT]: tabOrder },
    layoutByWorktree: { [WT]: { type: 'leaf', groupId: GROUP } },
    activeGroupIdByWorktree: { [WT]: GROUP },
    activeBrowserTabIdByWorktree: {
      [WT]: activeUnifiedTabId === STALE_UNIFIED_TAB_ID ? STALE_WORKSPACE_ID : PAGE_ID
    },
    activeBrowserTabId: activeUnifiedTabId === STALE_UNIFIED_TAB_ID ? STALE_WORKSPACE_ID : PAGE_ID,
    activeTabType: 'browser',
    activeTabTypeByWorktree: { [WT]: 'browser' }
  })
}

describe('mirrored browser tab deduplication', () => {
  beforeEach(() => resetWebSessionTabsSyncTestState())

  it('merges a stale local row into the mirrored host row for the same page id and keeps user position', () => {
    const state = makeDuplicateState(STALE_UNIFIED_TAB_ID, [
      STALE_UNIFIED_TAB_ID,
      TERM_TAB,
      PAGE_ID
    ])
    const next = {
      ...state,
      ...applyWebSessionTabsSnapshot(
        state,
        makeSnapshot([makeHostBrowserTab()], { activeTabType: 'browser', activeTabId: PAGE_ID }),
        ENV,
        NOW + 20
      )
    }

    expect(next.browserTabsByWorktree[WT]?.map((workspace) => workspace.id)).toEqual([PAGE_ID])
    expect(next.browserPagesByWorkspace[STALE_WORKSPACE_ID]).toBeUndefined()
    expect(next.browserPagesByWorkspace[PAGE_ID]?.map((page) => page.id)).toEqual([PAGE_ID])
    expect(next.remoteBrowserPageHandlesByPageId[PAGE_ID]).toMatchObject({
      environmentId: ENV,
      remotePageId: PAGE_ID
    })
    const browserTabs = (next.unifiedTabsByWorktree[WT] ?? []).filter(
      (tab) => tab.contentType === 'browser'
    )
    expect(browserTabs.map((tab) => [tab.id, tab.entityId])).toEqual([[PAGE_ID, PAGE_ID]])
    expect(next.groupsByWorktree[WT]?.[0]?.tabOrder).toEqual([PAGE_ID, TERM_TAB])
    expect(next.groupsByWorktree[WT]?.[0]?.activeTabId).toBe(PAGE_ID)
    expect(next.tabBarOrderByWorktree[WT]).toEqual([PAGE_ID, TERM_TAB])
    expect(next.activeBrowserTabIdByWorktree[WT]).toBe(PAGE_ID)
    expect(next.activeBrowserTabId).toBe(PAGE_ID)
  })

  it('merges a stale row from a retired environment into the host row and keeps position and focus', () => {
    const stalePage = makeBrowserPage({
      id: PAGE_ID,
      workspaceId: STALE_WORKSPACE_ID,
      browserRuntimeEnvironmentId: OLD_ENV,
      remoteBrowserPageId: PAGE_ID
    })
    const state = {
      ...makeState({
        browserTabsByWorktree: {
          [WT]: [
            { ...stalePage, id: STALE_WORKSPACE_ID, activePageId: PAGE_ID, pageIds: [PAGE_ID] }
          ]
        },
        browserPagesByWorkspace: {
          [STALE_WORKSPACE_ID]: [stalePage]
        },
        unifiedTabsByWorktree: {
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
              createdAt: NOW - 10
            },
            {
              id: STALE_UNIFIED_TAB_ID,
              entityId: STALE_WORKSPACE_ID,
              groupId: GROUP,
              worktreeId: WT,
              contentType: 'browser',
              label: 'Search',
              customLabel: null,
              color: null,
              sortOrder: 1,
              createdAt: NOW
            }
          ]
        },
        groupsByWorktree: {
          [WT]: [
            {
              id: GROUP,
              worktreeId: WT,
              activeTabId: STALE_UNIFIED_TAB_ID,
              tabOrder: [TERM_TAB, STALE_UNIFIED_TAB_ID],
              recentTabIds: [STALE_UNIFIED_TAB_ID]
            }
          ]
        },
        tabBarOrderByWorktree: { [WT]: [TERM_TAB, STALE_UNIFIED_TAB_ID] },
        layoutByWorktree: { [WT]: { type: 'leaf', groupId: GROUP } },
        activeGroupIdByWorktree: { [WT]: GROUP },
        activeBrowserTabIdByWorktree: { [WT]: STALE_WORKSPACE_ID },
        activeBrowserTabId: STALE_WORKSPACE_ID,
        activeTabType: 'browser',
        activeTabTypeByWorktree: { [WT]: 'browser' }
      }),
      removedRuntimeEnvironmentIds: new Set([OLD_ENV])
    }

    const next = {
      ...state,
      ...applyWebSessionTabsSnapshot(
        state,
        makeSnapshot([makeHostBrowserTab()], { activeTabType: 'browser', activeTabId: PAGE_ID }),
        ENV,
        NOW + 20
      )
    }

    expect(next.browserTabsByWorktree[WT]?.map((workspace) => workspace.id)).toEqual([PAGE_ID])
    expect(next.browserPagesByWorkspace[STALE_WORKSPACE_ID]).toBeUndefined()
    const browserTabs = (next.unifiedTabsByWorktree[WT] ?? []).filter(
      (tab) => tab.contentType === 'browser'
    )
    expect(browserTabs.map((tab) => [tab.id, tab.entityId])).toEqual([[PAGE_ID, PAGE_ID]])
    expect(next.groupsByWorktree[WT]?.[0]?.tabOrder).toEqual([TERM_TAB, PAGE_ID])
    expect(next.groupsByWorktree[WT]?.[0]?.activeTabId).toBe(PAGE_ID)
    expect(next.tabBarOrderByWorktree[WT]).toEqual([TERM_TAB, PAGE_ID])
    expect(next.activeBrowserTabIdByWorktree[WT]).toBe(PAGE_ID)
    expect(next.remoteBrowserPageHandlesByPageId[PAGE_ID]).toMatchObject({
      environmentId: ENV,
      remotePageId: PAGE_ID
    })
  })

  it('keeps focus on the surviving row when a focused stale row in another split is merged', () => {
    const SECOND_GROUP = 'group-2'
    const base = makeDuplicateState(STALE_UNIFIED_TAB_ID, [TERM_TAB, PAGE_ID, STALE_UNIFIED_TAB_ID])
    const state = {
      ...base,
      unifiedTabsByWorktree: {
        [WT]: (base.unifiedTabsByWorktree[WT] ?? []).map((tab) =>
          tab.id === STALE_UNIFIED_TAB_ID ? { ...tab, groupId: SECOND_GROUP } : tab
        )
      },
      groupsByWorktree: {
        [WT]: [
          {
            id: GROUP,
            worktreeId: WT,
            activeTabId: TERM_TAB,
            tabOrder: [TERM_TAB, PAGE_ID],
            recentTabIds: [TERM_TAB, PAGE_ID]
          },
          {
            id: SECOND_GROUP,
            worktreeId: WT,
            activeTabId: STALE_UNIFIED_TAB_ID,
            tabOrder: [STALE_UNIFIED_TAB_ID],
            recentTabIds: [STALE_UNIFIED_TAB_ID]
          }
        ]
      },
      layoutByWorktree: {
        [WT]: {
          type: 'split' as const,
          direction: 'horizontal' as const,
          first: { type: 'leaf' as const, groupId: GROUP },
          second: { type: 'leaf' as const, groupId: SECOND_GROUP }
        }
      },
      activeGroupIdByWorktree: { [WT]: SECOND_GROUP }
    }

    const next = {
      ...state,
      ...applyWebSessionTabsSnapshot(
        state,
        makeSnapshot([makeHostBrowserTab()], { activeTabType: 'terminal', activeTabId: TERM_TAB }),
        ENV,
        NOW + 20
      )
    }

    expect(next.browserTabsByWorktree[WT]?.map((workspace) => workspace.id)).toEqual([PAGE_ID])
    expect(next.groupsByWorktree[WT]?.map((group) => group.id)).toEqual([GROUP])
    expect(next.groupsByWorktree[WT]?.[0]?.activeTabId).toBe(PAGE_ID)
    expect(next.activeGroupIdByWorktree[WT]).toBe(GROUP)
    expect(next.activeBrowserTabIdByWorktree[WT]).toBe(PAGE_ID)
    expect(next.activeBrowserTabId).toBe(PAGE_ID)
    expect(next.activeTabType).toBe('browser')
  })

  it('stays on the activated tab across repeated snapshots and focus intents with no flip-back', () => {
    let state = makeDuplicateState(PAGE_ID, [TERM_TAB, PAGE_ID, STALE_UNIFIED_TAB_ID])

    for (let version = 1; version <= 3; version++) {
      recordWebSessionFocusIntent({ environmentId: ENV }, WT, PAGE_ID)
      const snapshot = makeSnapshot([makeHostBrowserTab()], {
        snapshotVersion: version,
        activeTabType: 'browser',
        activeTabId: PAGE_ID
      })
      state = {
        ...state,
        ...applyWebSessionTabsSnapshot(state, snapshot, ENV, NOW + version * 10)
      }
      expect(state.browserTabsByWorktree[WT]?.map((workspace) => workspace.id)).toEqual([PAGE_ID])
      expect(state.groupsByWorktree[WT]?.[0]?.tabOrder).toEqual([TERM_TAB, PAGE_ID])
      expect(state.groupsByWorktree[WT]?.[0]?.activeTabId).toBe(PAGE_ID)
      expect(state.activeBrowserTabIdByWorktree[WT]).toBe(PAGE_ID)
      expect(state.activeBrowserTabId).toBe(PAGE_ID)
      expect(state.activeTabType).toBe('browser')
    }
  })

  it('leaves a normal local browser tab with no host row untouched', () => {
    const localPage = makeBrowserPage({
      id: LOCAL_PAGE_ID,
      workspaceId: LOCAL_WORKSPACE_ID,
      url: 'https://local.example.com/',
      title: 'Local Docs',
      browserRuntimeEnvironmentId: undefined,
      remoteBrowserPageId: undefined
    })
    const state = makeState({
      browserTabsByWorktree: {
        [WT]: [
          {
            ...localPage,
            id: LOCAL_WORKSPACE_ID,
            activePageId: LOCAL_PAGE_ID,
            pageIds: [LOCAL_PAGE_ID]
          }
        ]
      },
      browserPagesByWorkspace: {
        [LOCAL_WORKSPACE_ID]: [localPage]
      },
      unifiedTabsByWorktree: {
        [WT]: [
          {
            id: LOCAL_UNIFIED_TAB_ID,
            entityId: LOCAL_WORKSPACE_ID,
            groupId: GROUP,
            worktreeId: WT,
            contentType: 'browser',
            label: 'Local Docs',
            customLabel: null,
            color: null,
            sortOrder: 0,
            createdAt: NOW
          }
        ]
      },
      groupsByWorktree: {
        [WT]: [
          {
            id: GROUP,
            worktreeId: WT,
            activeTabId: LOCAL_UNIFIED_TAB_ID,
            tabOrder: [LOCAL_UNIFIED_TAB_ID]
          }
        ]
      },
      layoutByWorktree: { [WT]: { type: 'leaf', groupId: GROUP } },
      activeGroupIdByWorktree: { [WT]: GROUP },
      activeBrowserTabIdByWorktree: { [WT]: LOCAL_WORKSPACE_ID },
      activeBrowserTabId: LOCAL_WORKSPACE_ID,
      activeTabType: 'browser',
      activeTabTypeByWorktree: { [WT]: 'browser' }
    })

    const next = {
      ...state,
      ...applyWebSessionTabsSnapshot(
        state,
        makeSnapshot([makeHostBrowserTab()], { activeTabType: 'browser', activeTabId: PAGE_ID }),
        ENV,
        NOW + 20
      )
    }

    expect(next.browserTabsByWorktree[WT]?.map((workspace) => workspace.id)).toEqual([
      LOCAL_WORKSPACE_ID,
      PAGE_ID
    ])
    expect(next.browserPagesByWorkspace[LOCAL_WORKSPACE_ID]).toEqual([localPage])
    expect(next.remoteBrowserPageHandlesByPageId[LOCAL_PAGE_ID]).toBeUndefined()
    expect(next.groupsByWorktree[WT]?.[0]?.activeTabId).toBe(LOCAL_UNIFIED_TAB_ID)
  })

  it('leaves the host owner tab list unchanged when a peer echoes the owner page id', () => {
    const ownerPage = makeBrowserPage({
      id: PAGE_ID,
      workspaceId: PAGE_ID,
      browserRuntimeEnvironmentId: undefined,
      remoteBrowserPageId: undefined
    })
    const state = makeState({
      browserTabsByWorktree: {
        [WT]: [{ ...ownerPage, id: PAGE_ID, activePageId: PAGE_ID, pageIds: [PAGE_ID] }]
      },
      browserPagesByWorkspace: {
        [PAGE_ID]: [ownerPage]
      },
      unifiedTabsByWorktree: {
        [WT]: [
          {
            id: PAGE_ID,
            entityId: PAGE_ID,
            groupId: GROUP,
            worktreeId: WT,
            contentType: 'browser',
            label: 'Search',
            customLabel: null,
            color: null,
            sortOrder: 0,
            createdAt: NOW
          }
        ]
      },
      groupsByWorktree: {
        [WT]: [{ id: GROUP, worktreeId: WT, activeTabId: PAGE_ID, tabOrder: [PAGE_ID] }]
      },
      layoutByWorktree: { [WT]: { type: 'leaf', groupId: GROUP } },
      activeGroupIdByWorktree: { [WT]: GROUP },
      activeBrowserTabIdByWorktree: { [WT]: PAGE_ID },
      activeBrowserTabId: PAGE_ID,
      activeTabType: 'browser',
      activeTabTypeByWorktree: { [WT]: 'browser' }
    })

    const next = {
      ...state,
      ...applyWebSessionTabsSnapshot(
        state,
        makeSnapshot([makeHostBrowserTab()], { activeTabType: 'browser', activeTabId: PAGE_ID }),
        ENV,
        NOW + 20
      )
    }

    expect(next.browserTabsByWorktree[WT]?.map((workspace) => workspace.id)).toEqual([PAGE_ID])
    expect(next.browserPagesByWorkspace[PAGE_ID]).toEqual([ownerPage])
    expect(next.remoteBrowserPageHandlesByPageId[PAGE_ID]).toBeUndefined()
    expect(next.groupsByWorktree[WT]?.[0]?.tabOrder).toEqual([PAGE_ID])
    expect(next.groupsByWorktree[WT]?.[0]?.activeTabId).toBe(PAGE_ID)
    expect(next.activeBrowserTabId).toBe(PAGE_ID)
    expect(next.activeTabType).toBe('browser')
  })
})
