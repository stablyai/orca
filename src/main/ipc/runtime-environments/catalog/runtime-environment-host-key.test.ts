import { describe, expect, it } from 'vitest'
import { createEnvironmentFromPairingOffer } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { fingerprintOrchestrationPeer } from '../../../runtime/orchestration/federation/environment-transport'
import {
  publicRuntimeEnvironmentWithHostKey,
  runtimeHostKeyFingerprint
} from './runtime-environment-host-key'

const HOST_PUBLIC_KEY_B64 = Buffer.alloc(32, 7).toString('base64')

describe('publicRuntimeEnvironmentWithHostKey', () => {
  it('derives matching peerFingerprint for direct paired servers and omits it for shared-host endpoints', () => {
    const direct = createEnvironmentFromPairingOffer({
      id: 'env_direct',
      name: 'Direct Server',
      now: 1_700_000_000_000,
      offer: {
        v: 2,
        endpoint: 'ws://127.0.0.1:6768',
        deviceToken: 'tok_direct_device',
        publicKeyB64: HOST_PUBLIC_KEY_B64
      }
    })
    const directPublic = publicRuntimeEnvironmentWithHostKey(direct)
    expect(directPublic.hostKeyFingerprint).toBe(runtimeHostKeyFingerprint(HOST_PUBLIC_KEY_B64))
    expect(directPublic.peerFingerprint).toBe(fingerprintOrchestrationPeer(HOST_PUBLIC_KEY_B64))

    const shared = createEnvironmentFromPairingOffer({
      id: 'env_shared',
      name: 'Shared Agent Host',
      now: 1_700_000_000_000,
      offer: {
        v: 2,
        endpoint: 'ws://127.0.0.1:6768',
        deviceToken: 'shared-host:env_shared',
        publicKeyB64: HOST_PUBLIC_KEY_B64
      }
    })
    const sharedPublic = publicRuntimeEnvironmentWithHostKey(shared)
    expect(sharedPublic.hostKeyFingerprint).toBe(runtimeHostKeyFingerprint(HOST_PUBLIC_KEY_B64))
    expect(sharedPublic.peerFingerprint).toBeUndefined()
  })
})
