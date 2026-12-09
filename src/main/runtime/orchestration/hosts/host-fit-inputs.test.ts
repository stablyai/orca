import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../db/orchestration-db'
import { claimHostJob } from '../db/hosts/host-job-store'
import { countHostLoads } from '../db/hosts/host-load'
import { defaultHostSettings } from '../../../../shared/orchestration/hosts/host-registry-contract'
import type { PlacementCandidate } from '../../../../shared/orchestration/hosts/host-placement'
import { holdHost } from './host-placement-holds'
import { withInFlight } from './host-fit-inputs'

const releases: (() => void)[] = []
let db: OrchestrationDb

afterEach(() => {
  releases.splice(0).forEach((release) => release())
  db.close()
})

describe('withInFlight', () => {
  it('counts a start in flight once when its host already lists its work', () => {
    db = new OrchestrationDb(':memory:')
    claimHostJob(db, 'listed', {
      jobId: 'job_1',
      environmentId: 'srv',
      peerFingerprint: null,
      pairingRevision: null,
      hostName: 'srv',
      notifyTo: null,
      hostRepo: null,
      worktree: 'wt',
      command: 'true'
    })
    releases.push(holdHost('srv', { key: 'listed' }), holdHost('srv', { key: 'not-yet-listed' }))
    const host: PlacementCandidate = {
      ...defaultHostSettings('srv'),
      environmentId: 'srv',
      name: 'srv',
      facts: null,
      leaseState: 'live',
      load: countHostLoads(db, ['srv']).get('srv') ?? 0,
      identityChangedAt: null,
      probeError: null,
      logins: null
    }
    expect(withInFlight(db, [host])[0].load).toBe(2)
  })
})
