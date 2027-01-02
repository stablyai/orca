import { describe, expect, it } from 'vitest'
import type { RuntimeMobileSessionClientTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { RuntimeMobileSessionTabsResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { buildHeadlessMobileSessionTabGroups } from '../../terminal/surface/mobile-session-layout-projection'
import { ClientSessionTabSelectionStore } from './client-session-tab-selection'

const WORKTREE = 'wt-1'

function headlessTerminalSnapshot(
  parentIds: readonly string[],
  activeParentId: string,
  existing?: RuntimeMobileSessionTabsResult
): RuntimeMobileSessionTabsResult {
  const tabs: RuntimeMobileSessionClientTab[] = parentIds.map((parentId) => ({
    type: 'terminal',
    id: `${parentId}::1`,
    title: parentId,
    parentTabId: parentId,
    leafId: `${parentId}::1`,
    isActive: parentId === activeParentId,
    status: 'pending-handle',
    terminal: null
  }))
  const activeTab = tabs.find((tab) => tab.isActive) ?? null
  return {
    worktree: WORKTREE,
    publicationEpoch: 'epoch',
    snapshotVersion: 1,
    activeGroupId: null,
    activeTabId: activeTab?.id ?? null,
    activeTabType: 'terminal',
    tabGroups: buildHeadlessMobileSessionTabGroups(WORKTREE, tabs, activeTab, existing?.tabGroups),
    tabs
  }
}

describe('client tab selection recency', () => {
  it('returns to the initially shown headless tab after closing the first client selection', () => {
    const selections = new ClientSessionTabSelectionStore()
    const open = headlessTerminalSnapshot(['A', 'B', 'C'], 'C')
    expect(selections.project(open, 'client').activeTabId).toBe('C::1')

    selections.activate(open, 'client', 'A::1')
    selections.forgetTabs(WORKTREE, ['A::1', 'A'])

    const afterClose = headlessTerminalSnapshot(['B', 'C'], 'C', open)
    expect(selections.project(afterClose, 'client').activeTabId).toBe('C::1')
  })
})
