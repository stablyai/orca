import { describe, expect, it } from 'vitest'
import type { HostAgent } from '../bridge/host-contract'
import { createIdleTracker } from './idle-workers'

const MINUTE = 60_000

function agent(paneId: string, name: string, status: HostAgent['status']): HostAgent {
  const session = { kind: 'id' as const, value: `session-${paneId}` }
  return { paneId, seatId: 'w1', name, kind: 'claude', cwd: null, status, alive: true, session }
}

describe('closing idle workers', () => {
  it('closes only workers still confirmed idle when their turn to close comes', async () => {
    const now = 100 * MINUTE
    let agents = [
      agent('p1', 'worker-q-1', 'idle'),
      agent('p2', 'worker-q-2', 'idle'),
      agent('p3', 'worker-q-3', 'done'),
      agent('p4', 'worker-q-4', 'idle'),
      agent('p5', 'architect', 'idle')
    ]
    const written = new Map([['p4', now - 5 * MINUTE]])
    const tracker = createIdleTracker({
      activityAt: async (found) => written.get(found.paneId) ?? now - 30 * MINUTE,
      now: () => now
    })
    const confirmed = await tracker.idleWorkers(agents)
    expect(confirmed.map((worker) => worker.target.name)).toEqual([
      'worker-q-1',
      'worker-q-2',
      'worker-q-3'
    ])

    const closed: string[] = []
    const host = {
      agents: async () => agents,
      close: async (paneId: string) => {
        closed.push(paneId)
        // Both change while the first close is running.
        agents = [agents[0]!, agent('p2', 'worker-q-2', 'working'), agent('p3', 'tester', 'idle')]
      }
    }
    await tracker.closeIdle(
      host,
      confirmed.map((worker) => worker.target)
    )
    expect(closed).toEqual(['p1'])
  })
})
