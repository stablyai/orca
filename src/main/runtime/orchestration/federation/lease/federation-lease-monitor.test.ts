import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { OrchestrationEnvironmentTransport } from '../environment-transport'
import { OrchestrationDb } from '../../db/orchestration-db'
import { commitServerProbe } from './federation-lease-commit'
import { forgetInactiveDispatchLeases } from './federation-lease-decisions'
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

  it('keeps a lost lease when its host later reports the worker stopped, not when it finished', () => {
    const monitor = new FederationLeaseMonitor({
      db: () => db,
      transport: () => null,
      evidence: null,
      config: CONFIG,
      now: () => now
    })
    monitor.confirmServerLost('env-1')
    const report = db.db.prepare(
      `UPDATE remote_dispatches SET status = ?, worker_state = ? WHERE dispatch_id = 'd-1'`
    )

    report.run('failed', 'stopped')
    forgetInactiveDispatchLeases(db, new Set())
    expect(monitor.getDispatchLease('d-1')?.state).toBe('lost')

    // A resume of it that failed settled it here; it stays lost for the next try.
    db.db.prepare(`UPDATE remote_dispatches SET task_settled_here = 2`).run()
    db.db
      .prepare(
        `INSERT INTO task_move_generations (task_id, generation, current_dispatch_id, state)
         VALUES ('task-1', 1, 'd-1', 'failed')`
      )
      .run()
    forgetInactiveDispatchLeases(db, new Set())
    expect(monitor.getDispatchLease('d-1')?.state).toBe('lost')

    report.run('completed', 'succeeded')
    forgetInactiveDispatchLeases(db, new Set())
    expect(monitor.getDispatchLease('d-1')).toBeNull()
  })

  it('does not let a probe answered before an explicit loss bring the host back live', async () => {
    let answer: (value: unknown) => void = () => {}
    let probing: () => void = () => {}
    const probed = new Promise<void>((resolve) => (probing = resolve))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the probe reads only resolve() and call().
    const transport = {
      resolve: () => ({ environmentId: 'env-1', peerFingerprint: 'fp-1', pairingRevision: 1 }),
      call: () => {
        probing()
        return new Promise((resolve) => (answer = resolve))
      }
    } as unknown as OrchestrationEnvironmentTransport
    const monitor = new FederationLeaseMonitor({
      db: () => db,
      transport: () => transport,
      evidence: null,
      config: CONFIG,
      now: () => now
    })
    monitor.ensure(true)
    await probed
    monitor.confirmServerLost('env-1')
    answer({ ok: true, result: { hostIncarnation: 'h-1' }, _meta: { runtimeId: 'rt-1' } })
    await new Promise((resolve) => setImmediate(resolve))
    monitor.stop()

    expect(monitor.list().servers.find((s) => s.environmentId === 'env-1')?.state).toBe('lost')
    expect(monitor.getDispatchLease('d-1')?.state).toBe('lost')
  })
})
