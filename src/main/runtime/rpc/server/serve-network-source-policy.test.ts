import { describe, expect, it } from 'vitest'
import { resolveServeNetworkSourcePolicy } from './serve-network-source-policy'

describe('resolveServeNetworkSourcePolicy', () => {
  it('keeps refusing public sources when the pairing address is link-local or a wildcard', () => {
    for (const pairingAddress of [
      '169.254.10.20',
      'ws://169.254.10.20:6768',
      '[::ffff:169.254.10.20]',
      '0251.0376.10.20',
      'fe80::1',
      '0.0.0.0'
    ]) {
      const policy = resolveServeNetworkSourcePolicy({
        options: { allowPublic: false, pairingAddress },
        record: { guardSince: 0 },
        devices: []
      })
      expect(policy, pairingAddress).toEqual({ kind: 'local-only' })
    }
  })

  it('allows public sources when the pairing address is a MagicDNS name, as for any hostname', () => {
    const policy = resolveServeNetworkSourcePolicy({
      options: { allowPublic: false, pairingAddress: 'node.example.ts.net' },
      record: { guardSince: 0 },
      devices: []
    })
    expect(policy).toEqual({ kind: 'public-allowed', reason: 'pairing-address' })
  })
})
