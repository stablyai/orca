import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import { commitServerProbe } from './federation-lease-commit'
import { FederationLeaseMonitor } from './federation-lease-monitor'

const T0 = Date.parse('2026-12-01T10:00:00Z')
const CONFIG = {
  probeIntervalMs: 10_000,
  probeTimeoutMs: 5_000,
  suspectAfterMs: 45_000,
  evidenceIntervalMs: 60_000,
  laptopGraceMs: 120_000,
  awayMaxMs: 600_000
}

let db: OrchestrationDb
let now = T0

beforeEach(() => {
  db = new OrchestrationDb(':memory:')
  now = T0
  db.db
    .prepare(
      `INSERT INTO remote_dispatches (dispatch_id, conversation_id, run_id, environment_id, task_id, status, created_at)
       VALUES ('d-1', 'conv-1', 'run-1', 'env-1', 'task-1', 'dispatched', '2026-12-01 09:59:00')`
    )
    .run()
})

afterEach(() => db.close())

describe('FederationLeaseMonitor', () => {
  it('keeps work on a lost host lost after a resume that started nothing gives its lease back', () => {
    const monitor = new FederationLeaseMonitor({
      db: () => db,
      transport: () => null,
      evidence: null,
      config: CONFIG,
      now: () => now
    })
    monitor.confirmServerLost('env-1')
    expect(monitor.getDispatchLease('d-1')?.state).toBe('lost')

    now = T0 + 5_000
    const at = new Date(now).toISOString()
    expect(monitor.resolve('d-1', { kind: 'moving', operationId: 'op-1', at })).toBe(true)
    expect(monitor.resolve('d-1', { kind: 'resumed', at }, { movingOperationId: 'op-1' })).toBe(
      true
    )

    now = T0 + 15_000
    commitServerProbe(db, {
      environmentId: 'env-1',
      environmentName: null,
      outcome: { kind: 'unreachable' },
      evidence: null,
      now,
      watchedSince: T0,
      suspectAfterMs: CONFIG.suspectAfterMs
    })
    const lease = monitor.getDispatchLease('d-1')
    expect(lease?.state).toBe('lost')
    expect(lease?.resolution).toBeNull()
  })
})
