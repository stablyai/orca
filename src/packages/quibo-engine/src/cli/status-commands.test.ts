import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Machine, Ticket, TicketEvent } from '../contracts'
import type { EngineConnection } from './engine-connection'
import { printStatus } from './status-commands'

const ticket = (number: number, status: Ticket['status'], extra: Partial<Ticket> = {}): Ticket => ({
  id: `t${number}`,
  number,
  projectId: 'p1',
  title: `Ticket ${number}`,
  body: '',
  status,
  priority: 0,
  version: 1,
  workflowName: null,
  reason: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...extra
})

const event = (ticketId: string, sequence: number, type: string): TicketEvent => ({
  id: `e${sequence}`,
  sequence,
  ticketId,
  author: { kind: 'engine', memberId: null, machineId: null, role: 'owner' },
  type,
  data: {},
  createdAt: `2026-01-01T00:00:0${sequence}.000Z`
})

function fakeEngine(
  machines: Machine[],
  tickets: Ticket[],
  history: Record<string, TicketEvent[]>
): Pick<EngineConnection, 'call'> {
  const call = (group: string, name: string, ...args: unknown[]): Promise<unknown> => {
    if (group === 'machines' && name === 'list') {
      return Promise.resolve(machines)
    }
    if (group === 'tickets' && name === 'list') {
      return Promise.resolve(tickets)
    }
    if (group === 'tickets' && name === 'history') {
      return Promise.resolve(history[args[0] as string] ?? [])
    }
    return Promise.reject(new Error(`unexpected ${group}.${name}`))
  }
  return { call } as unknown as Pick<EngineConnection, 'call'>
}

describe('status command', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('summarises machines, counts tickets by status and shows the latest event of running tickets', async () => {
    const lines: string[] = []
    vi.spyOn(console, 'log').mockImplementation((line: unknown) => void lines.push(String(line)))

    const machine: Machine = {
      id: 'm1',
      ownerId: 'o1',
      name: 'mini',
      kind: 'computer',
      runAgents: true,
      lastSeenAt: null,
      version: null,
      secretNames: [],
      blockedReason: 'low disk',
      maxConcurrent: null
    }
    const engine = fakeEngine(
      [machine],
      [
        ticket(1, 'open'),
        ticket(2, 'open'),
        ticket(3, 'running', { priority: 2, reason: 'building' }),
        ticket(4, 'done'),
        ticket(5, 'running', { title: 'Second' })
      ],
      {
        t3: [event('t3', 7, 'claimed'), event('t3', 9, 'step-finished'), event('t3', 8, 'started')],
        t5: []
      }
    )

    await printStatus(engine)

    const text = lines.join('\n')
    expect(text).toContain('mini  computer  run-agents on  never seen  low disk')
    expect(text).toMatch(/open\s+2\n/)
    expect(text).toMatch(/waiting\s+0\n/)
    expect(text).toMatch(/running\s+2\n/)
    expect(text).toMatch(/done\s+1\n/)
    expect(text).toContain('#3  p2  Ticket 3\n  reason  building\n  latest  ')
    expect(text).toContain('step-finished')
    expect(text).not.toContain('claimed')
    expect(text).toContain('#5  p0  Second\n  latest  no events yet')
  })

  it('says so when nothing is running', async () => {
    const lines: string[] = []
    vi.spyOn(console, 'log').mockImplementation((line: unknown) => void lines.push(String(line)))

    await printStatus(fakeEngine([], [ticket(1, 'done')], {}))

    expect(lines.join('\n')).toContain('Running\n  none')
  })
})
