import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SessionRelevantField } from './workspace-session'

const NON_TITLE_KEYED_FIELDS: readonly SessionRelevantField[] = [
  'activeRepoId',
  'activeWorktreeId',
  'activeWorkspaceKey',
  'activeWorkspaceExecutionHostId',
  'activeTabId',
  'browserUrlHistory',
  'workspaceDocHistory',
  'lastVisitedAtByWorktreeId',
  'activeTabIdByWorktree',
  'activeBrowserTabIdByWorktree',
  'defaultTerminalTabsAppliedByWorktreeId',
  'activeGroupIdByWorktree',
  'activeTabTypeByWorktree',
  'activeFileIdByWorktree',
  'terminalLayoutsByTabId',
  'groupsByWorktree',
  'layoutByWorktree',
  'ptyIdsByTabId',
  'lastKnownRelayPtyIdByTabId'
]

describe('switch-off parity: non-title session scopes stay on the whole path', () => {
  afterEach(() => {
    vi.doUnmock('../../../../../shared/workspace-layout/layout-owner-switch')
    vi.resetModules()
  })

  it('returns whole for focus, visit, and selection fields when ORCA_LAYOUT_OWNER_IS_MAIN is false', async () => {
    vi.resetModules()
    vi.doMock('../../../../../shared/workspace-layout/layout-owner-switch', () => ({
      ORCA_LAYOUT_OWNER_IS_MAIN: false
    }))
    const { linkRecordWrite, tabBucketDraft } =
      await import('../../../store/record-transitions/keyed-record-transitions')
    const { resolveSessionFieldChangeScope } = await import('./session-write-tab-changes')

    const wt = 'repo-1::/wt-1'
    const prevMap = { [wt]: 100 }
    const nextMap = linkRecordWrite({ [wt]: 200 }, prevMap, [wt])
    const prevFields: Record<string, unknown> = {
      activeRepoId: 'repo-1',
      activeWorktreeId: wt,
      lastVisitedAtByWorktreeId: prevMap,
      activeTabIdByWorktree: prevMap,
      activeBrowserTabIdByWorktree: prevMap,
      defaultTerminalTabsAppliedByWorktreeId: prevMap,
      activeGroupIdByWorktree: prevMap,
      activeTabTypeByWorktree: prevMap,
      activeFileIdByWorktree: prevMap,
      terminalLayoutsByTabId: prevMap,
      groupsByWorktree: prevMap,
      layoutByWorktree: prevMap,
      ptyIdsByTabId: prevMap,
      lastKnownRelayPtyIdByTabId: prevMap
    }
    const nextFields: Record<string, unknown> = {
      ...prevFields,
      activeRepoId: 'repo-2',
      activeWorktreeId: 'repo-2::/wt-2',
      lastVisitedAtByWorktreeId: nextMap,
      activeTabIdByWorktree: nextMap,
      activeBrowserTabIdByWorktree: nextMap,
      defaultTerminalTabsAppliedByWorktreeId: nextMap,
      activeGroupIdByWorktree: nextMap,
      activeTabTypeByWorktree: nextMap,
      activeFileIdByWorktree: nextMap,
      terminalLayoutsByTabId: nextMap,
      groupsByWorktree: nextMap,
      layoutByWorktree: nextMap,
      ptyIdsByTabId: nextMap,
      lastKnownRelayPtyIdByTabId: nextMap
    }

    const prevTabs = {
      [wt]: [{ id: 'tab-1', title: 'Old' }]
    }
    const nextTabsDraft = tabBucketDraft(prevTabs)
    nextTabsDraft.set(wt, [{ id: 'tab-1', title: 'New' }])
    const nextTabs = nextTabsDraft.finish()

    for (const field of NON_TITLE_KEYED_FIELDS) {
      const scope = resolveSessionFieldChangeScope({
        field,
        persistKeyed: true,
        prevFields,
        nextFields,
        prevTerminalTabs: prevTabs,
        terminalTabs: prevTabs,
        prevTabsSource: prevTabs,
        tabsSource: prevTabs,
        prevUnifiedTabs: {},
        unifiedTabs: {},
        prevUnifiedTabsSource: {},
        unifiedTabsSource: {}
      })
      expect(scope, `field ${field} should stay whole when switch is off`).toBe('whole')
    }

    // Pre-existing terminal title scope still resolves keyed buckets with switch off.
    const titleScope = resolveSessionFieldChangeScope({
      field: 'tabsByWorktree',
      persistKeyed: true,
      prevFields,
      nextFields,
      prevTerminalTabs: prevTabs,
      terminalTabs: nextTabs,
      prevTabsSource: prevTabs,
      tabsSource: nextTabs,
      prevUnifiedTabs: {},
      unifiedTabs: {},
      prevUnifiedTabsSource: {},
      unifiedTabsSource: {}
    })
    expect(titleScope).toEqual(new Set([wt]))
  })
})
