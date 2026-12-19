import { describe, expect, it } from 'vitest'
import type { AgentListStatus } from '../../../src/shared/agent-status/presentation/agent-list-status'
import {
  agentListRowsIn,
  buildAgentList,
  DEFAULT_AGENT_LIST_VIEW,
  type AgentListGroupBy,
  type AgentListSection
} from './agent-list-model'
import type { AgentListInput, AgentListRow } from './agent-list-rows'
import {
  agentSectionDisclosureKey,
  agentWorkersDisclosureKey,
  buildAgentListWindow,
  settleAgentListPaging,
  toggleAgentListSection,
  type AgentListPaging,
  type AgentListWindowState
} from './agent-list-window'
import {
  BIG_WORKSPACE,
  COORDINATOR,
  LARGE_LIST_NOW,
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

function listFor(groupBy: AgentListGroupBy, query = '', from: AgentListInput = input) {
  const view = { ...DEFAULT_AGENT_LIST_VIEW, groupBy }
  return buildAgentList(from, { view, hostFilter: null, query }).sections
}

const settle = (
  paging: AgentListPaging | null,
  sections: readonly AgentListSection[],
  query = ''
) => settleAgentListPaging(paging, { resetKey: `w|${query}`, latchKey: 'w' }, sections, !query)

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
    openByDefault: settle(null, groupBy === 'status' ? [] : sections).openByDefault ?? new Set(),
    disclosure: () => undefined,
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
      disclosure: (key) => (key === agentSectionDisclosureKey('status', 'idle') ? true : undefined)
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
      disclosure: (key) =>
        key === agentWorkersDisclosureKey(`mac:${COORDINATOR}`) ? true : undefined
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

  it('keeps the latched groups through a live reorder, a search and its clearing', () => {
    const before = listFor('workspace')
    const latched = settle(null, before)
    // The fourth group's agent becomes the newest anywhere, so it now leads.
    const [moved] = before[3].rows
    const bump = (entry: (typeof moved)['entry']) => {
      const activity = entry.agent.activity
      return entry === moved.entry && activity?.listed
        ? { ...entry, agent: { ...entry.agent, activity: { ...activity, sortAt: LARGE_LIST_NOW } } }
        : entry
    }
    const live: AgentListInput = {
      ...input,
      worktreeInfo: Object.fromEntries(
        Object.entries(input.worktreeInfo).map(([id, info]) => [
          id,
          { ...info, agents: info.agents?.map(bump) }
        ])
      )
    }
    const after = listFor('workspace', '', live)
    expect(after[0].key).toBe(before[3].key)
    expect(settle(latched, after)).toBe(latched)

    const searched = settle(latched, listFor('workspace', BIG_WORKSPACE, live), BIG_WORKSPACE)
    const cleared = settle(searched, after)
    expect(cleared.openByDefault).toBe(latched.openByDefault)
    const view = windowFor(after, 'workspace', {
      openByDefault: cleared.openByDefault ?? new Set()
    })
    expect(view.sections.slice(0, 5).map((s) => s.open)).toEqual([false, true, true, true, false])
  })

  it('opens a collapsed section or group with a full page, not its preview', () => {
    for (const [groupBy, key] of [
      ['status', 'done'],
      ['workspace', `mac:${BIG_WORKSPACE}`]
    ] as const) {
      const sections = listFor(groupBy)
      const paging = settle(null, groupBy === 'status' ? [] : sections)
      const disclosureKey = agentSectionDisclosureKey(groupBy, key)
      const closed = windowFor(sections, groupBy, {
        disclosure: (k) => (k === disclosureKey ? false : undefined)
      })
      const entry = closed.sections.find((s) => s.key === key)
      if (!entry) {
        throw new Error(`no ${key} section`)
      }
      expect(entry.open).toBe(false)
      const { shown } = toggleAgentListSection(paging, entry)
      const reopened = windowFor(sections, groupBy, { shown })
      expect(reopened.sections.find((s) => s.key === key)?.data).toHaveLength(25)
    }
  })

  it('keeps a group as the user left it when the latched three change', () => {
    const sections = listFor('workspace')
    const [first, , , fourth] = sections
    // The user closed the leading group and opened the fourth.
    const disclosure = (key: string) =>
      key === agentSectionDisclosureKey('workspace', first.key)
        ? false
        : key === agentSectionDisclosureKey('workspace', fourth.key)
          ? true
          : undefined
    const openOf = (openByDefault: ReadonlySet<string>) => {
      const view = windowFor(sections, 'workspace', { disclosure, openByDefault })
      return view.sections.slice(0, 4).map((s) => s.open)
    }
    expect(openOf(new Set([first.key]))).toEqual([false, false, false, true])
    // A refresh latches another three: neither group flips.
    expect(openOf(new Set([fourth.key]))).toEqual([false, false, false, true])
  })

  it('lets the latest tap stand when the default changed under an earlier choice', () => {
    const sections = listFor('workspace')
    const latched = new Set([sections[0].key])
    const unlatched = new Set<string>()
    const choices = new Map<string, boolean>()
    const first = (openByDefault: ReadonlySet<string>) => {
      const disclosure = (key: string) => choices.get(key)
      return windowFor(sections, 'workspace', { disclosure, openByDefault }).sections[0]
    }
    const tap = (openByDefault: ReadonlySet<string>) => {
      const entry = first(openByDefault)
      if (!entry.disclosureKey) {
        throw new Error('no disclosure key')
      }
      choices.set(entry.disclosureKey, !entry.open)
    }
    // Closed while it started open, then opened while it started closed.
    tap(latched)
    tap(unlatched)
    expect([first(latched).open, first(unlatched).open]).toEqual([true, true])
  })

  it.each([false, true])(
    'keeps the explicit choice after two taps and a re-latch (default open: %s)',
    (defaultOpen) => {
      const sections = listFor('workspace')
      const latched = new Set([sections[0].key])
      const unlatched = new Set<string>()
      const before = defaultOpen ? latched : unlatched
      const after = defaultOpen ? unlatched : latched
      const choices = new Map<string, boolean>()
      const first = (openByDefault: ReadonlySet<string>) =>
        windowFor(sections, 'workspace', {
          disclosure: (key) => choices.get(key),
          openByDefault
        }).sections[0]
      expect(choices.size).toBe(0)
      expect(first(after).open).toBe(!defaultOpen)
      const states = [first(before).open]
      for (let tap = 0; tap < 2; tap++) {
        const entry = first(before)
        if (!entry.disclosureKey) {
          throw new Error('no disclosure key')
        }
        choices.set(entry.disclosureKey, !entry.open)
        states.push(first(before).open)
      }
      states.push(first(after).open)
      expect(states).toEqual(defaultOpen ? [true, false, true, true] : [false, true, false, false])
      expect(choices.size).toBe(1)
    }
  )

  it('gives an offline computer with no rows a header with nothing to fold', () => {
    const offline: AgentListInput = {
      ...input,
      hosts: [...input.hosts, { id: 'old' }],
      hostStates: { ...input.hostStates, old: 'disconnected' },
      worktreeInfo: {
        ...input.worktreeInfo,
        old: { hostId: 'old', totalWorktrees: 0, activeCount: 0 }
      }
    }
    const sections = listFor('desktop', '', offline)
    const old = windowFor(sections, 'desktop').sections.find((s) => s.key === 'old')
    expect([old?.total, old?.disclosureKey]).toEqual([0, undefined])
    expect(old?.section.lastSeen?.offline).toBe(true)
  })

  it('ignores inherited Object.prototype keys when reading section paging counts', () => {
    const [sample] = listFor('agent')
    const section: AgentListSection = { ...sample, key: 'constructor', title: 'constructor' }
    const view = windowFor([section], 'agent')
    const [entry] = view.sections
    expect(entry.data.length).toBeGreaterThan(0)
    expect(entry.remaining).toBe(entry.total - entry.data.length)
    const reopened = toggleAgentListSection(settle(null, [section]), { ...entry, open: false })
    expect(reopened.shown.constructor).toBe(25)
  })

  it('assigns unique keys when a surfaced worker is also expanded under its coordinator', () => {
    const mac = input.worktreeInfo.mac
    const [lead] = mac.agents ?? []
    const worker = mac.agents?.find((entry) => entry.agent.parentPaneKey === COORDINATOR)
    if (!lead || !worker || !worker.agent.activity?.listed) {
      throw new Error('missing coordinator or worker fixture')
    }
    const surfaced: AgentListInput = {
      ...input,
      hosts: [{ id: 'mac' }],
      worktreeInfo: {
        mac: {
          ...mac,
          agents: [
            lead,
            {
              ...worker,
              agent: {
                ...worker.agent,
                activity: { ...worker.agent.activity, status: 'waiting', sortAt: LARGE_LIST_NOW }
              }
            }
          ]
        }
      }
    }
    const view = windowFor(listFor('desktop', '', surfaced), 'desktop', {
      disclosure: (key) =>
        key === agentWorkersDisclosureKey(`mac:${COORDINATOR}`) ? true : undefined
    })
    const keys = view.sections.flatMap((section) => section.data.map((item) => item.key))
    expect(keys).toEqual([
      `mac:${worker.agent.paneKey}`,
      `mac:${COORDINATOR}`,
      `mac:${COORDINATOR}>mac:${worker.agent.paneKey}`
    ])
    expect(new Set(keys).size).toBe(keys.length)
  })
})
