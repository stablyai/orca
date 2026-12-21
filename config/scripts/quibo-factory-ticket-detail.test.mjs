import { describe, expect, it } from 'vitest'
import { registerDetail } from '../../resources/plugins/launch/quibo.quibo-factory/worker/detail.mjs'

const T0 = Date.parse('2026-12-01T10:00:00Z')
const at = (minutes) => new Date(T0 + minutes * 60_000).toISOString()

function harness(rows) {
  const handlers = {}
  const orca = {
    panels: { handle: (name, fn) => void (handlers[name] = fn) },
    settings: { get: async () => '' }
  }
  const reader = {
    tickets: async () => [
      {
        id: 'Q-7',
        title: 'Fix login',
        phase: 'in-progress',
        flow: 'feature',
        body: {},
        updated_at: at(0)
      }
    ],
    events: async ({ limit }) => rows.slice(0, limit),
    close: async () => {}
  }
  registerDetail(orca, async () => reader)
  return (input) => handlers.ticket(input)
}

const event = (id, minutes, kind, body = {}, by = 'architect') => ({
  id,
  ts: at(minutes),
  kind,
  by,
  body,
  inserted_at: at(minutes)
})

describe('quibo-factory ticket detail', () => {
  it('lists claims as runs with machine, end time and open runs, and events oldest first', async () => {
    const ticket = harness([
      event(4, 20, 'ticket.commented', { text: 'Pushed a fix.' }, 'builder-1'),
      event(3, 10, 'claim.claimed', { claimNumber: 2, machineId: 'cloud' }, 'dispatcher'),
      event(2, 5, 'ticket.updated', {}),
      event(1, 0, 'claim.claimed', { claimNumber: 1, machineId: 'mini' }, 'dispatcher')
    ])
    const { ticket: detail } = await ticket({ id: 'Q-7' })
    expect(detail.runs).toEqual([
      { claimNumber: 1, machine: 'mini', startedAt: T0, endedAt: null },
      { claimNumber: 2, machine: 'cloud', startedAt: T0 + 600_000, endedAt: null }
    ])
    expect(detail.events.map((e) => e.id)).toEqual([1, 2, 3, 4])
    expect(detail.events.at(-1)).toMatchObject({ kind: 'ticket.commented', text: 'Pushed a fix.' })
  })

  it('closes a run at its release and leaves no run for a claim-less ticket', async () => {
    const ticket = harness([
      event(2, 15, 'claim.released', { claimNumber: 1, machineId: 'mini' }, 'dispatcher'),
      event(1, 0, 'claim.claimed', { claimNumber: 1, machineId: 'mini' }, 'dispatcher')
    ])
    const { ticket: detail } = await ticket({ id: 'Q-7' })
    expect(detail.runs).toEqual([
      { claimNumber: 1, machine: 'mini', startedAt: T0, endedAt: T0 + 900_000 }
    ])

    const empty = await harness([])({ id: 'Q-7' })
    expect(empty).toEqual({
      ticket: expect.objectContaining({ runs: [], events: [], truncated: false }),
      error: null,
      sample: false
    })
  })

  it('reports a missing ticket without a detail', async () => {
    expect(await harness([])({ id: 'Q-404' })).toEqual({ ticket: null, error: 'Ticket not found' })
  })
})
