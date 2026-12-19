import { describe, expect, it } from 'vitest'
import type { HostAgent, HostAgentStatus } from '../bridge/host-contract'
import { workerActionError, workerTarget, type WorkerAction } from './worker-actions'

const agent = (status: HostAgentStatus, name = 'worker-T-1'): HostAgent => ({
  paneId: 'w1:p1',
  seatId: 'w1',
  name,
  kind: 'claude',
  cwd: null,
  status,
  alive: true,
  session: { kind: 'id', value: 'a' }
})

describe('workerActionError', () => {
  it('allows each action only in the states that are safe for it', () => {
    const statuses: HostAgentStatus[] = ['idle', 'working', 'blocked', 'done', 'unknown']
    const allowed = (action: WorkerAction) =>
      statuses.filter(
        (status) => workerActionError([agent(status)], action, workerTarget(agent(status))) === null
      )
    expect(allowed('pause')).toEqual(['working'])
    expect(allowed('resume')).toEqual(['idle', 'done'])
    expect(allowed('stop')).toEqual(statuses)
  })

  it('refuses a reused pane and any pane that is not a worker', () => {
    const stale = { ...workerTarget(agent('working')), session: 'b' }
    expect(workerActionError([agent('working')], 'stop', stale)).not.toBeNull()
    const architect = agent('working', 'architect')
    expect(workerActionError([architect], 'stop', workerTarget(architect))).not.toBeNull()
  })
})
