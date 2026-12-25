import type {
  TerminalPaneLayoutNode,
  TerminalTab
} from '../../shared/workspace-layout/terminal-tab-types'

export const makeTerminalTab = (overrides: Partial<TerminalTab> = {}): TerminalTab => ({
  id: 'tab1',
  ptyId: 'pty1',
  worktreeId: 'repo1::/worktree',
  title: 'Terminal',
  customTitle: null,
  color: null,
  sortOrder: 0,
  createdAt: 1,
  ...overrides
})

export const TEST_LEAF_1 = '11111111-1111-4111-8111-111111111111'
export const TEST_LEAF_2 = '22222222-2222-4222-8222-222222222222'
export const TEST_LEAF_LIVE = '33333333-3333-4333-8333-333333333333'
export function makeBalancedLegacyPaneLayout(start: number, end: number): TerminalPaneLayoutNode {
  if (end - start === 1) {
    return { type: 'leaf', leafId: `pane:${start + 1}` }
  }
  const midpoint = Math.floor((start + end) / 2)
  return {
    type: 'split',
    direction: 'horizontal',
    first: makeBalancedLegacyPaneLayout(start, midpoint),
    second: makeBalancedLegacyPaneLayout(midpoint, end)
  }
}
