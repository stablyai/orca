import { afterEach, describe, expect, it, vi } from 'vitest'
import { setWorkerRole } from '../../../orchestration/worker-join/worker-role'
import {
  requestMobilePairingOffer,
  requestRuntimePairingOffer,
  type PairingOfferServer
} from './pairing-offer-requests'

function server(): PairingOfferServer {
  const fail = vi.fn(() => {
    throw new Error('must not mint')
  })
  return {
    getNetworkExposureBindHost: () => '0.0.0.0',
    ensureNetworkExposure: async () => {},
    createPairingOffer: fail,
    createMobilePairingOffer: fail,
    getBoundWebSocketHost: () => '0.0.0.0'
  }
}

describe('a worker pairs with nothing but its coordinator', () => {
  afterEach(() => setWorkerRole(false))

  it('refuses runtime and mobile offers while it is a worker', async () => {
    setWorkerRole(true)
    const s = server()
    expect(await requestRuntimePairingOffer(s, { address: '10.0.0.9' })).toMatchObject({
      available: false,
      reason: 'role_worker'
    })
    expect(await requestMobilePairingOffer(s, { address: '10.0.0.9' })).toMatchObject({
      available: false,
      reason: 'role_worker'
    })
    expect(s.createPairingOffer).not.toHaveBeenCalled()
  })
})
