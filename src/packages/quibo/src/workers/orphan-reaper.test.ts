import { describe, expect, it } from 'vitest'
import type { HostAgent } from '../bridge/host-contract'
import { closeStale, findStaleSessions, type TicketState } from './orphan-reaper'

const HOUR = 3_600_000
const NOW = Date.parse('2026-03-10T12:00:00Z')

function agent(paneId: string, name: string | null, status: HostAgent['status']): HostAgent {
  const session = { kind: 'id' as const, value: `session-${paneId}` }
  return { paneId, seatId: paneId, name, kind: 'claude', cwd: null, status, alive: true, session }
}

function ticket(id: string, phase: string, hoursAgo: number): TicketState {
  return { id, phase, updated_at: new Date(NOW - hoursAgo * HOUR).toISOString() }
}

const rules = { isClosed: (phase: string | null) => phase === 'done', now: () => NOW }

describe('orphan session reaper', () => {
  it('suggests only idle Quibo sessions whose known ticket has been closed for over a day', () => {
    const agents = [
      agent('p1', 'worker-q-1', 'idle'),
      agent('p2', 'tester-q-1-2', 'done'),
      agent('p3', 'architect', 'idle'),
      agent('p4', 'architect-q-1', 'idle'),
      agent('p5', 'worker-q-1', 'working'),
      agent('p6', 'worker-q-1', 'blocked'),
      agent('p7', 'worker-q-1', 'unknown'),
      agent('p8', null, 'idle'),
      agent('p9', 'shell-q-1', 'idle'),
      agent('p10', 'worker', 'idle'),
      agent('p11', 'worker-q-404', 'idle'),
      agent('p12', 'worker-q-2', 'idle'),
      agent('p13', 'worker-q-3', 'idle'),
      agent('p14', 'worker-q-4', 'idle')
    ]
    const tickets = [
      ticket('Q-1', 'done', 25),
      ticket('Q-2', 'done', 23),
      ticket('Q-3', 'review', 100),
      { id: 'Q-4', phase: 'done', updated_at: null }
    ]
    const found = findStaleSessions(agents, tickets, rules)
    expect(found.map((stale) => stale.target.paneId)).toEqual(['p1', 'p2'])
  })

  it('re-reads the session and its ticket before each confirmed close', async () => {
    let agents = ['1', '2', '3', '4', '5'].map((n) => agent(`p${n}`, `worker-q-${n}`, 'idle'))
    let tickets = ['1', '2', '3', '4', '5'].map((n) => ticket(`Q-${n}`, 'done', 48))
    const confirmed = findStaleSessions(agents, tickets, rules).map((stale) => stale.target)
    const closed: string[] = []
    const host = {
      agents: async () => agents,
      close: async (paneId: string) => {
        closed.push(paneId)
        // Everything else changes while the first pane closes.
        agents = [
          agent('p2', 'worker-q-2', 'working'),
          agent('p3', 'architect', 'idle'),
          agent('p4', 'worker-q-4', 'idle'),
          { ...agent('p5', 'worker-q-5', 'idle'), session: { kind: 'id', value: 'new' } }
        ]
        tickets = [...tickets.slice(0, 3), ticket('Q-4', 'review', 1), tickets[4]!]
      }
    }
    const result = await closeStale(host, confirmed, { ...rules, tickets: async () => tickets })
    expect(closed).toEqual(['p1'])
    expect(result.closed).toEqual(['worker-q-1'])
    expect(result.skipped.map((skip) => skip.name)).toEqual([
      'worker-q-2',
      'worker-q-3',
      'worker-q-4',
      'worker-q-5'
    ])
  })

  it('closes nothing when the tickets cannot be read', async () => {
    const agents = [agent('p1', 'worker-q-1', 'idle')]
    const [stale] = findStaleSessions(agents, [ticket('Q-1', 'done', 48)], rules)
    const closed: string[] = []
    const host = { agents: async () => agents, close: async (id: string) => void closed.push(id) }
    const offline = async () => {
      throw new Error('database offline')
    }
    await closeStale(host, [stale!.target], { ...rules, tickets: offline })
    expect(closed).toEqual([])
  })
})
