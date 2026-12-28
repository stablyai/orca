import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../db/orchestration-db'
import { startHostDrain, drainingHostIds } from '../db/hosts/host-drain-store'
import { writeFleetRole } from '../db/hosts/host-fleet-role-store'
import { resolveHostRoles } from './host-fleet-role'

let db: OrchestrationDb
afterEach(() => db.close())

function runtime(workerFleet: boolean) {
  return {
    parts: {
      host: {
        requireStore: () => ({ getSettings: () => ({ experimentalWorkerFleet: workerFleet }) })
      },
      orchestration: { getOrchestrationDb: () => db }
    }
  }
}

const servers = [
  // A server without a fingerprint never matches a stored role, not even a null one.
  { environmentId: 'mac', peerFingerprint: null },
  { environmentId: 'box', peerFingerprint: 'fp-box-new' },
  { environmentId: 'vm', peerFingerprint: 'fp-vm' }
]

describe('resolveHostRoles', () => {
  it('makes a paired server a worker only by the owner under its current pairing', () => {
    db = new OrchestrationDb(':memory:')
    writeFleetRole(db, 'vm', 'worker', 'fp-vm')
    // Set under an older pairing: a re-pair gets none of it.
    writeFleetRole(db, 'box', 'worker', 'fp-box-old')
    writeFleetRole(db, 'mac', 'worker', null)
    const roles = resolveHostRoles(runtime(true), servers, new Map())
    expect(Object.fromEntries(roles)).toEqual({
      local: { fleetRole: 'worker', workerVia: 'coordinator' },
      mac: { fleetRole: 'remote', workerVia: null },
      box: { fleetRole: 'remote', workerVia: null },
      vm: { fleetRole: 'worker', workerVia: 'owner' }
    })
  })

  it('says nothing while the worker fleet is off, so every host takes work as before', () => {
    db = new OrchestrationDb(':memory:')
    expect(resolveHostRoles(runtime(false), servers, new Map()).size).toBe(0)
  })

  it('keeps a leaving host leaving while work runs there, then makes it remote and ends its drain', () => {
    db = new OrchestrationDb(':memory:')
    startHostDrain(db, 'vm')
    writeFleetRole(db, 'vm', 'stopping', 'fp-vm', true)
    const busy = resolveHostRoles(runtime(true), servers, new Map([['vm', 1]]))
    expect(busy.get('vm')).toEqual({ fleetRole: 'stopping', workerVia: 'owner' })
    const idle = resolveHostRoles(runtime(true), servers, new Map([['vm', 0]]))
    expect(idle.get('vm')).toEqual({ fleetRole: 'remote', workerVia: null })
    expect(drainingHostIds(db).has('vm')).toBe(false)
    expect(resolveHostRoles(runtime(true), servers, new Map()).get('vm')?.fleetRole).toBe('remote')
  })

  it('leaves a drain the owner set before the host started leaving', () => {
    db = new OrchestrationDb(':memory:')
    startHostDrain(db, 'vm')
    writeFleetRole(db, 'vm', 'stopping', 'fp-vm', false)
    expect(resolveHostRoles(runtime(true), servers, new Map()).get('vm')?.fleetRole).toBe('remote')
    expect(drainingHostIds(db).has('vm')).toBe(true)
  })
})
