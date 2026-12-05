import { expect, it } from 'vitest'
import { FLOATING_TERMINAL_WORKTREE_ID as worktreeId } from '../../../../../shared/workspace/identity/floating-workspace-id'
import type { Tab, TabGroup } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { getFloatingWorkspaceVisibleTabs } from './floating-workspace-terminal-actions'

function measureVisibleTabOrder(count: number) {
  let comparisons = 0
  const group: TabGroup = {
    id: 'scratch-group',
    worktreeId,
    activeTabId: 'tab-1',
    tabOrder: Array.from({ length: count }, (_, index) => `tab-${count - index}`)
  }
  const placement = { worktreeId, color: null, sortOrder: 0, createdAt: 0 }
  const tabs: Tab[] = Array.from({ length: count }, (_, index) => ({
    ...placement,
    groupId: group.id,
    get id() {
      comparisons++
      return `tab-${index + 1}`
    },
    get entityId() {
      comparisons++
      return `terminal-${index + 1}`
    },
    contentType: 'terminal',
    customLabel: null,
    label: 'Shell'
  }))
  const terminals: TerminalTab[] = Array.from({ length: count }, (_, index) => ({
    ...placement,
    get id() {
      comparisons++
      return `terminal-${index + 1}`
    },
    ptyId: null,
    title: 'Shell',
    customTitle: null
  }))
  const order = getFloatingWorkspaceVisibleTabs(
    {
      activeGroupIdByWorktree: { [worktreeId]: group.id },
      groupsByWorktree: { [worktreeId]: [group] },
      browserTabsByWorktree: {},
      unifiedTabsByWorktree: { [worktreeId]: tabs },
      tabsByWorktree: { [worktreeId]: terminals },
      openFiles: [],
      activateTab: () => {},
      setActiveTab: () => {}
    },
    group
  )
  return { comparisons, order: order.map((entry) => entry.tabId) }
}

it('resolves the indexed shortcut order with linear tab identity reads', () => {
  const small = measureVisibleTabOrder(30)
  const large = measureVisibleTabOrder(300)
  expect(small.order).toHaveLength(30)
  expect(small.order[0]).toBe('tab-30')
  expect(large.order).toHaveLength(300)
  expect(large.order[0]).toBe('tab-300')
  expect(large.order.at(-1)).toBe('tab-1')
  expect(small.comparisons).toBe(330)
  expect(large.comparisons).toBe(3300)
})
