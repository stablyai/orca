import { describe, expect, it } from 'vitest'
import { KubeApiError } from '../../../resources/fleet/coordinator-chart/files/ha/k8s-api.mjs'
import {
  LeaseElection,
  LeaseLostError
} from '../../../resources/fleet/coordinator-chart/files/ha/lease-election.mjs'

function electionWith(current) {
  const api = async (method) => {
    if (method === 'GET') {
      return current
    }
    throw new KubeApiError(409, 'conflict')
  }
  const election = new LeaseElection({
    api,
    namespace: 'coordinators',
    name: 'leader',
    identity: 'orca-coordinator-0',
    leaseDurationMs: 15_000,
    monotonicMs: () => 0,
    wallMs: () => 0
  })
  election.held = {
    metadata: { resourceVersion: '1', annotations: {} },
    spec: { holderIdentity: 'orca-coordinator-0', leaseTransitions: 2 }
  }
  return election
}

describe('HA coordinator lease renewal', () => {
  it('treats repeated conflicts as contention while the lease still names this term', async () => {
    const election = electionWith({
      metadata: { resourceVersion: '2', annotations: {} },
      spec: { holderIdentity: 'orca-coordinator-0', leaseTransitions: 2 }
    })
    const error = await election.renew({}).catch((e) => e)
    expect(error).toBeInstanceOf(Error)
    expect(error).not.toBeInstanceOf(LeaseLostError)
  })

  it('reports a lost lease once a read shows another holder', async () => {
    const election = electionWith({
      metadata: { resourceVersion: '2', annotations: {} },
      spec: { holderIdentity: 'orca-coordinator-1', leaseTransitions: 3 }
    })
    await expect(election.renew({})).rejects.toBeInstanceOf(LeaseLostError)
  })
})
