import { describe, expect, it } from 'vitest'
import type { AgentListStatus } from '../../../src/shared/agent-status/presentation/agent-list-status'
import {
  agentListRowsIn,
  buildAgentList,
  DEFAULT_AGENT_LIST_VIEW,
  type AgentListGroupBy,
  type AgentListSection
} from './agent-list-model'
import type { AgentListRow } from './agent-list-rows'
import {
  agentSectionDisclosureKey,
  agentWorkersDisclosureKey,
  buildAgentListWindow,
  defaultOpenGroups,
  type AgentListWindowState
} from './agent-list-window'
import {
  BIG_WORKSPACE,
  COORDINATOR,
  largeAgentListInput
} from './test-support/large-agent-list-fixture'

// The load-order rule, spelled out: desktop's status order with every Done state equal.
const RANK: Record<AgentListStatus, number> = {
  waiting: 0,
  blocked: 1,
  permission: 2,
  failed: 3,
  unconfirmed: 4,
  working: 5,
  monitoring: 6,
  interrupted: 9,
  unverifiable: 9,
  done: 9,
  idle: 10
}

function expectRowOrder(rows: readonly AgentListRow[]) {
  for (let i = 1; i < rows.length; i++) {
    const [a, b] = [rows[i - 1], rows[i]]
    const order =
      RANK[a.dotState] - RANK[b.dotState] ||
      b.timeAt - a.timeAt ||
      Number(a.hostId > b.hostId) - Number(a.hostId < b.hostId) ||
      Number(a.key > b.key) - Number(a.key < b.key)
    expect(order, `${a.key} before ${b.key}`).toBeLessThan(0)
  }
}

const input = largeAgentListInput()

function listFor(groupBy: AgentListGroupBy, query = '') {
  const view = { ...DEFAULT_AGENT_LIST_VIEW, groupBy }
  return buildAgentList(input, { view, hostFilter: null, query }).sections
}

function windowFor(
  sections: readonly AgentListSection[],
  groupBy: AgentListGroupBy,
  state: Partial<AgentListWindowState> = {}
) {
  return buildAgentListWindow(sections, {
    groupBy,
    searching: false,
    shown: {},
    groupsShown: 20,
    workersShown: {},
    openByDefault: groupBy === 'status' ? new Set() : defaultOpenGroups(sections),
    toggled: () => false,
    ...state
  })
}

const rowsOf = (section: { data: readonly { kind: string; row?: AgentListRow }[] }) =>
  section.data.flatMap((item) => (item.kind === 'row' && item.row ? [item.row] : []))

describe('Agents tab load order at owner scale', () => {
  it('opens Status with 55 rows: Needs you 25, Failed, Working and Done 10, Idle collapsed', () => {
    const sections = listFor('status')
    const view = windowFor(sections, 'status')
    expect(view.sections.map((s) => [s.key, s.data.length, s.total, s.remaining])).toEqual([
      ['needs-you', 25, 36, 11],
      ['failed', 10, 25, 15],
      ['working', 10, 185, 175],
      ['done', 10, 744, 734],
      ['idle', 0, 2_080, 0]
    ])
    for (const section of view.sections) {
      expectRowOrder(rowsOf(section))
    }
    expect(rowsOf(view.sections[3])[0].dotState).toBe('done')
    const needsYouHosts = rowsOf(view.sections[0]).map((row) => row.hostId)
    expect(new Set(needsYouHosts).size).toBeGreaterThan(1)
    // Bulk actions still reach every row, not the slice.
    expect(agentListRowsIn(sections)).toHaveLength(3_070)
  })

  it('adds one page per tap and opens Idle with one page', () => {
    const sections = listFor('status')
    const more = windowFor(sections, 'status', {
      shown: { done: 35 },
      toggled: (key) => key === agentSectionDisclosureKey('status', 'idle')
    })
    const done = more.sections.find((s) => s.key === 'done')
    const idle = more.sections.find((s) => s.key === 'idle')
    expect([done?.data.length, done?.remaining]).toEqual([35, 709])
    expect([idle?.open, idle?.data.length]).toEqual([true, 25])
  })

  it('keeps the 940-agent workspace to a 5-row preview and 25-row pages in Workspace view', () => {
    const sections = listFor('workspace')
    const view = windowFor(sections, 'workspace')
    expect(view.sections).toHaveLength(20)
    expect(view.sections.map((s) => s.open)).toEqual([true, true, true, ...Array(17).fill(false)])
    expect(Math.max(...view.sections.map((s) => s.data.length))).toBe(5)
    const [big] = view.sections
    expect(big.section.title).toBe(BIG_WORKSPACE)
    expect(rowsOf(big).map((row) => row.dotState)).toEqual([
      'waiting',
      'failed',
      'failed',
      'working',
      'working'
    ])
    expect([big.total, big.remaining]).toEqual([640, 635])

    const workers = windowFor(sections, 'workspace', {
      toggled: (key) => key === agentWorkersDisclosureKey(`mac:${COORDINATOR}`)
    }).sections[0].data
    expect(workers.filter((item) => item.kind === 'row' && item.row.depth > 0)).toHaveLength(25)
    expect(workers.find((item) => item.kind === 'workers-more')).toMatchObject({ remaining: 275 })

    expect(windowFor(sections, 'workspace', { groupsShown: 40 }).sections).toHaveLength(40)
  })

  it('searches as one flat list in row order, 25 at a time, idle last', () => {
    const sections = listFor('workspace', BIG_WORKSPACE)
    const view = windowFor(sections, 'workspace', { searching: true })
    expect(view.sections).toHaveLength(1)
    const [results] = view.sections
    expect([results.section.kind, results.data.length, results.total]).toEqual(['search', 25, 940])
    expectRowOrder(sections[0].rows)
    const firstIdle = sections[0].rows.findIndex((row) => row.dotState === 'idle')
    expect(sections[0].rows.slice(firstIdle).every((row) => row.dotState === 'idle')).toBe(true)
  })
})
