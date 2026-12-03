import { describe, expect, it, vi } from 'vitest'
import {
  getDefaultPersistedState,
  getDefaultWorkspaceSession
} from '../../../../shared/orca-profiles/constants'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { normalizeLoadedLocalSession } from '../profile-loading/normalize-loaded-state-collections'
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

  it('collapses saved duplicates in local workspaceSession on load and marks save needed', () => {
    const defaults = getDefaultPersistedState('/tmp/test-home')
    const markNeedsSave = vi.fn()
    const parsed: PersistedState = {
      ...defaults,
      workspaceSession: makeOldDuplicatedSession(STALE_UNIFIED_TAB_ID, STALE_WORKSPACE_ID, [
        STALE_UNIFIED_TAB_ID,
        TERM_TAB,
        PAGE_ID
      ])
    }

    const loaded = normalizeLoadedLocalSession(parsed, defaults, markNeedsSave)

    expect(markNeedsSave).toHaveBeenCalledTimes(1)
    expect(loaded.browserTabsByWorktree?.[WT]?.map((workspace) => workspace.id)).toEqual([PAGE_ID])
    expect(loaded.tabGroups?.[WT]?.[0]?.tabOrder).toEqual([PAGE_ID, TERM_TAB])
    expect(loaded.tabGroups?.[WT]?.[0]?.activeTabId).toBe(PAGE_ID)
    expect(loaded.activeBrowserTabIdByWorktree?.[WT]).toBe(PAGE_ID)
  })

  it('leaves distinct local browser tabs and single-tab owner sessions untouched on load', () => {
    const defaults = getDefaultPersistedState('/tmp/test-home')
    const pageA = {
      id: 'local-page-a',
      workspaceId: 'local-ws-a',
      worktreeId: WT,
      url: 'https://a.example.com/',
      title: 'A',
      loading: false,
      faviconUrl: null,
      canGoBack: false,
      canGoForward: false,
      loadError: null,
      createdAt: NOW
    }
    const pageB = {
      ...pageA,
      id: 'local-page-b',
      workspaceId: 'local-ws-b',
      url: 'https://b.example.com/',
      title: 'B',
      createdAt: NOW + 1
    }
    const localSession: WorkspaceSessionState = {
      ...defaults.workspaceSession,
      browserTabsByWorktree: {
        [WT]: [
          { ...pageA, id: 'local-ws-a', activePageId: pageA.id, pageIds: [pageA.id] },
          { ...pageB, id: 'local-ws-b', activePageId: pageB.id, pageIds: [pageB.id] }
        ]
      },
      browserPagesByWorkspace: {
        'local-ws-a': [pageA],
        'local-ws-b': [pageB]
      },
      activeBrowserTabIdByWorktree: { [WT]: 'local-ws-b' },
      unifiedTabs: {
        [WT]: [
          {
            id: 'tab-a',
            entityId: 'local-ws-a',
            groupId: GROUP,
            worktreeId: WT,
            contentType: 'browser',
            label: 'A',
            customLabel: null,
            color: null,
            sortOrder: 0,
            createdAt: NOW
          },
          {
            id: 'tab-b',
            entityId: 'local-ws-b',
            groupId: GROUP,
            worktreeId: WT,
            contentType: 'browser',
            label: 'B',
            customLabel: null,
            color: null,
            sortOrder: 1,
            createdAt: NOW + 1
          }
        ]
      },
      tabGroups: {
        [WT]: [{ id: GROUP, worktreeId: WT, activeTabId: 'tab-b', tabOrder: ['tab-a', 'tab-b'] }]
      }
    }
    const markNeedsSave = vi.fn()
    const parsed: PersistedState = { ...defaults, workspaceSession: localSession }

    const loaded = normalizeLoadedLocalSession(parsed, defaults, markNeedsSave)

    expect(markNeedsSave).not.toHaveBeenCalled()
    expect(loaded.browserTabsByWorktree?.[WT]?.map((workspace) => workspace.id)).toEqual([
      'local-ws-a',
      'local-ws-b'
    ])
    expect(loaded.tabGroups?.[WT]?.[0]?.tabOrder).toEqual(['tab-a', 'tab-b'])
    expect(loaded.activeBrowserTabIdByWorktree?.[WT]).toBe('local-ws-b')
  })
})
