import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import {
  createBellUnreadByPaneKeySelector,
  isTerminalBellMarkerUnread,
  terminalBellTabId,
  terminalBellUnreadForPane
} from './agent-row-terminal-bell'

const read = (relative: string) =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8')

it('marks the sidebar row unread for a tab that rang its terminal bell', () => {
  expect(terminalBellUnreadForPane({ 'tab-1': 'terminal-bell' }, 'tab-1:leaf')).toBe(true)
  expect(terminalBellUnreadForPane({ 'tab-1': false }, 'tab-1:leaf')).toBe(false)
  expect(terminalBellUnreadForPane({}, 'tab-1:leaf')).toBe(false)
  expect(terminalBellUnreadForPane(undefined, 'tab-1:leaf')).toBe(false)
  expect(terminalBellTabId('tab-1:leaf')).toBe('tab-1')
  expect(isTerminalBellMarkerUnread('terminal-bell')).toBe(true)
  expect(isTerminalBellMarkerUnread(false)).toBe(false)
})

it('connects bell unread to visible rows, summary subscriptions, and slot invalidation', () => {
  const agents = read('./WorktreeCardAgents.tsx')
  expect(agents).toContain("useAppStoreEntry('unreadTerminalTabs', terminalBellTabId(paneKey))")
  expect(agents).toContain('isAgentRowUnvisited(row, acknowledgedAt) || bellUnread')
  const summary = read('./worktree-card-agent-keyed-summary.tsx')
  expect(summary).toContain("'agentStatusByPaneKey', 'acknowledgedAgentsByPaneKey', 'unreadTerminalTabs'")
  const invalidation = read('../slots/worktree-card-slot-invalidation.ts')
  expect(invalidation).toContain('unreadTerminalTabs: state.unreadTerminalTabs')
  expect(invalidation).toContain('before.unreadTerminalTabs, after.unreadTerminalTabs')
  const compact = read('./worktree-card-compact-agents.tsx')
  expect(compact).toContain('bellUnreadByPaneKey')
  expect(compact).toContain('summary-terminal-bell')
  const keyed = read('./worktree-card-agent-keyed-summary.tsx')
  expect(keyed).toContain('bellUnreadByPaneKey={bellUnreadByPaneKey}')
  const shared = read('../../threads/unified/SharedHomeThreads.tsx')
  expect(shared).toContain(
    "from '@/components/sidebar/workspace-card/activity/agent-row-terminal-bell'"
  )
  expect(shared).toContain("useAppStoreEntry('unreadTerminalTabs', thread.tab.id)")
  expect(shared).toContain('unread={isTerminalBellMarkerUnread(bellMarker)}')
  expect(compact).toContain(
    "from '#shared/agent-status/presentation/agent-type-label'"
  )
})

it('returns the same bell snapshot while the marker map is unchanged', () => {
  const select = createBellUnreadByPaneKeySelector(['tab-1:leaf', 'tab-2:leaf'])
  const first = { 'tab-1': 'terminal-bell' }
  const one = select(first)
  expect(select(first)).toBe(one)
  const second = { 'tab-2': 'terminal-bell' }
  const two = select(second)
  expect(two).not.toBe(one)
  expect(two?.['tab-2:leaf']).toBe(true)
})
