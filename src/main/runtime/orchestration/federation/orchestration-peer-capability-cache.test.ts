import { describe, expect, it } from 'vitest'
import {
  ORCHESTRATION_FEDERATION_STRUCTURED_READ_RUNTIME_CAPABILITY,
  ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY
} from '../../../../shared/orchestration/orchestration-runtime-capabilities'
import type { RuntimeCapability } from '../../../../shared/remote-runtime/protocol/protocol-version'
import type { RuntimeStatus } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { OrchestrationPeerCapabilityCache } from './orchestration-peer-capability-cache'

const PEER = 'peer-fp-1'
const CAP_A = ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY
const CAP_B = ORCHESTRATION_FEDERATION_STRUCTURED_READ_RUNTIME_CAPABILITY

function makeStatus(
  runtimeId: string,
  capabilities: readonly RuntimeCapability[] = []
): RuntimeStatus {
  return {
    runtimeId,
    rendererGraphEpoch: 0,
    graphStatus: 'ready',
    authoritativeWindowId: null,
    liveTabCount: 0,
    liveLeafCount: 0,
    capabilities: [...capabilities]
  }
}

describe('OrchestrationPeerCapabilityCache', () => {
  it('accepts a same-epoch probe when concurrent observeEpoch or remember advances sequence', async () => {
    const cache = new OrchestrationPeerCapabilityCache()
    cache.observeEpoch(PEER, 'epoch-1')

    let probeCalls = 0
    const decision = await cache.resolve({
      peerFingerprint: PEER,
      expectedRuntimeEpoch: 'epoch-1',
      capability: CAP_A,
      probe: async () => {
        probeCalls += 1
        // Simulate concurrent federation sync / fleet snapshot observing the same epoch during status.get.
        cache.observeEpoch(PEER, 'epoch-1')
        cache.remember(PEER, 'epoch-1', CAP_B, true)
        return makeStatus('epoch-1', [])
      }
    })

    expect(probeCalls).toBe(1)
    expect(decision).toEqual({
      runtimeEpoch: 'epoch-1',
      supported: false,
      cached: false
    })
  })

  it('preserves a concurrent remember verdict for the same capability instead of overwriting it with status.get', async () => {
    const cache = new OrchestrationPeerCapabilityCache()
    cache.observeEpoch(PEER, 'epoch-1')

    const decision = await cache.resolve({
      peerFingerprint: PEER,
      expectedRuntimeEpoch: 'epoch-1',
      capability: CAP_B,
      probe: async () => {
        // Older host supports CAP_B at runtime via RPC answer while omitting it from status.capabilities.
        cache.remember(PEER, 'epoch-1', CAP_B, true)
        return makeStatus('epoch-1', [])
      }
    })

    expect(decision).toEqual({
      runtimeEpoch: 'epoch-1',
      supported: true,
      cached: true
    })
    expect(cache.knownSupport(PEER, 'epoch-1', CAP_B)).toEqual({
      runtimeEpoch: 'epoch-1',
      supported: true,
      cached: true
    })
  })
})
