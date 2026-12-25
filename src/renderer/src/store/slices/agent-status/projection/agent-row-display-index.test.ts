import { describe, expect, it } from 'vitest'
import type { DashboardAgentRow } from '@/lib/agent-status/presentation/dashboard-agent-row'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { AgentRowDisplayIndex } from './agent-row-display-index'

function makeRow(paneKey: string, overrides: Partial<DashboardAgentRow> = {}): DashboardAgentRow {
  const worktreeId = overrides.tab?.worktreeId ?? 'owner-a'
  const state = overrides.state ?? 'working'
  const agentType = overrides.agentType ?? 'claude'
  return {
    paneKey,
    agentType,
    state,
    startedAt: 1,
    tab: makeTab({ id: `tab-${paneKey}`, worktreeId }),
    entry: {
      paneKey,
      prompt: '',
      state: state === 'idle' || state === 'unverifiable' ? 'done' : state,
      agentType,
      stateStartedAt: 1,
      updatedAt: 1,
      stateHistory: []
    },
    ...overrides
  }
}

function makeChildRow(
  paneKey: string,
  parentPaneKey: string,
  overrides: Partial<DashboardAgentRow> = {}
): DashboardAgentRow {
  const base = makeRow(paneKey, overrides)
  return {
    ...base,
    entry: {
      ...base.entry,
      orchestration: {
        parentPaneKey,
        taskId: `task-${paneKey}`,
        dispatchId: `dispatch-${paneKey}`
      }
    }
  }
}

describe('AgentRowDisplayIndex', () => {
  it('preserves placement and summary when a pane moves to a new owner arranged before the old owner', () => {
    const index = new AgentRowDisplayIndex()
    const row = makeRow('pane-1')

    index.arrange('owner-a', [row])
    index.arrange('owner-b', [row])

    expect(index.roots('owner-a')).toEqual([])
    expect(index.summary('owner-a')).toEqual([])
    expect(index.roots('owner-b')).toEqual(['pane-1'])
    expect(index.summary('owner-b')).toEqual([
      {
        state: 'working',
        count: 1,
        identities: [{ agentType: 'claude', count: 1 }],
        icons: [{ paneKey: 'pane-1', agentType: 'claude' }]
      }
    ])

    index.arrange('owner-a', [])

    expect(index.summary('owner-b')).toEqual([
      {
        state: 'working',
        count: 1,
        identities: [{ agentType: 'claude', count: 1 }],
        icons: [{ paneKey: 'pane-1', agentType: 'claude' }]
      }
    ])
    expect(index.summary('owner-a')).toEqual([])

    // In-place update after move targets the new owner cleanly.
    index.update('pane-1', makeRow('pane-1', { state: 'blocked', agentType: 'codex' }))
    expect(index.summary('owner-b')).toEqual([
      {
        state: 'blocked',
        count: 1,
        identities: [{ agentType: 'codex', count: 1 }],
        icons: [{ paneKey: 'pane-1', agentType: 'codex' }]
      }
    ])
    expect(index.summary('owner-a')).toEqual([])
  })

  it('keeps lineage, descendants, and changed notifications consistent when parent or child moves owners', () => {
    const index = new AgentRowDisplayIndex()
    const parent = makeRow('p1', { state: 'idle' })
    const child = makeChildRow('c1', 'p1', { state: 'blocked' })
    const grandchild = makeChildRow('g1', 'c1', { state: 'working' })

    index.arrange('owner-a', [parent, child, grandchild])
    expect(index.children('p1').signal).toBe('blocked')
    expect(index.children('c1').signal).toBe('working')

    // Move only c1 to owner-b: p1 loses c1 & g1 descendants, g1 is promoted to root in owner-a, c1 loses stale children.
    const changed = index.arrange('owner-b', [makeRow('c1', { state: 'done' })])
    expect(changed).toContain('p1')
    expect(changed).toContain('c1')
    expect(index.children('p1').keys).toEqual([])
    expect(index.children('p1').signal).toBeUndefined()
    expect(index.children('c1').keys).toEqual([])
    expect(index.roots('owner-a')).toEqual(['p1', 'g1'])
    expect(index.summary('owner-a')).toEqual([
      {
        state: 'working',
        count: 1,
        identities: [{ agentType: 'claude', count: 1 }],
        icons: [{ paneKey: 'g1', agentType: 'claude' }]
      },
      {
        state: 'idle',
        count: 1,
        identities: [{ agentType: 'claude', count: 1 }],
        icons: [{ paneKey: 'p1', agentType: 'claude' }]
      }
    ])
    expect(index.summary('owner-b')).toEqual([
      {
        state: 'done',
        count: 1,
        identities: [{ agentType: 'claude', count: 1 }],
        icons: [{ paneKey: 'c1', agentType: 'claude' }]
      }
    ])

    // Removing c1 from owner-b does not corrupt owner-a, and updating promoted g1 updates owner-a summary.
    index.arrange('owner-b', [])
    expect(index.summary('owner-b')).toEqual([])
    index.update('g1', makeRow('g1', { state: 'blocked' }))
    expect(index.summary('owner-a')[0]).toMatchObject({ state: 'blocked', count: 1 })
  })

  it('deduplicates duplicate paneKeys in arrange and isolates captured snapshots across moves', () => {
    const index = new AgentRowDisplayIndex()
    const parent = makeRow('p1', { state: 'idle' })
    const child = makeChildRow('c1', 'p1', { state: 'working' })

    index.arrange('owner-a', [parent, child, child])
    expect(index.children('p1').keys).toEqual(['c1'])

    const snapshot = index.capture()
    index.arrange('owner-b', [child])

    expect(index.children('p1').keys).toEqual([])
    expect(snapshot.children('p1').keys).toEqual(['c1'])
    expect(snapshot.summary('owner-b')).toEqual([])
  })
})
