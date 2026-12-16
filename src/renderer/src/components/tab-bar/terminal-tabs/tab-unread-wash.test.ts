import { beforeEach, expect, it, vi } from 'vitest'

let flagSet = false
vi.mock('@/store/slices/workspace-attention/workspace-unread-flag-reads', () => ({
  isWorkspaceFlagSet: () => flagSet
}))

import { gridTabHasUnread, showsTabUnreadWash, tabUnreadWashClassName } from './tab-unread-wash'

function stub<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies only the state the grid tab unread rule reads.
  return value as T
}

// Workspace "w": an agent tab "agent" (pane "agent:1", turn finished at 100) and a plain tab "plain".
function state(
  overrides: {
    acknowledgedAt?: number
    markers?: Record<string, true>
    turnState?: string
    noAgents?: boolean
  } = {}
) {
  const turns = new Map(
    overrides.noAgents
      ? []
      : [['agent:1', { state: overrides.turnState ?? 'done', stateStartedAt: 100 }]]
  )
  return stub<Parameters<typeof gridTabHasUnread>[0]>({
    agentStatusByPaneKey: Object.assign(turns, {
      projection: {
        tabKeys: (tabId: string) => (tabId === 'agent' && !overrides.noAgents ? ['agent:1'] : []),
        keys: () => (overrides.noAgents ? [] : ['agent:1']),
        rowWorktree: () => 'w'
      }
    }),
    acknowledgedAgentsByPaneKey: { 'agent:1': overrides.acknowledgedAt ?? 0 },
    unreadTerminalTabs: {},
    unreadAgentCompletionPanes: overrides.markers ?? {},
    tabsByWorktree: { w: [{ id: 'agent' }, { id: 'plain' }] }
  })
}

beforeEach(() => {
  flagSet = false
})

it('a tab whose agent finished a turn nobody acknowledged is unread, marker or not', () => {
  expect(gridTabHasUnread(state(), 'w', 'agent', true)).toBe(true)
  expect(gridTabHasUnread(state(), 'w', 'plain', true)).toBe(false)
})

it('a green workspace whose tab marker was dropped still shows on its agent tab', () => {
  flagSet = true
  expect(gridTabHasUnread(state({ acknowledgedAt: 200 }), 'w', 'agent', true)).toBe(true)
  expect(gridTabHasUnread(state({ acknowledgedAt: 200 }), 'w', 'plain', true)).toBe(false)
})

it('the workspace flag goes to agent tabs only when no tab carries unread of its own', () => {
  flagSet = true
  const elsewhere = state({ acknowledgedAt: 200, markers: { 'other:1': true } })
  expect(gridTabHasUnread(elsewhere, 'w', 'agent', true)).toBe(false)
})

it('read and unflagged, nothing is unread', () => {
  expect(gridTabHasUnread(state({ acknowledgedAt: 200 }), 'w', 'agent', true)).toBe(false)
})

it('outside a grid cell an unread tab keeps the usual wash exactly', () => {
  expect(tabUnreadWashClassName(false)).toBe('bg-annotation-highlight/10')
  expect(tabUnreadWashClassName(true)).toContain('grid-view-unread')
})

it('a turn still running is not unread output', () => {
  expect(gridTabHasUnread(state({ turnState: 'working' }), 'w', 'agent', true)).toBe(false)
})

it('with no agent tab left, the cell’s shown tab carries the workspace flag', () => {
  flagSet = true
  expect(gridTabHasUnread(state({ noAgents: true }), 'w', 'plain', true)).toBe(true)
  expect(gridTabHasUnread(state({ noAgents: true }), 'w', 'plain', false)).toBe(false)
})

it('in a grid cell the wash stays while the agent is live (a background shell); elsewhere it hides', () => {
  const live = { hasUnread: true, editing: false, live: true }
  expect(showsTabUnreadWash({ ...live, inGridCell: true })).toBe(true)
  expect(showsTabUnreadWash({ ...live, inGridCell: false })).toBe(false)
})
