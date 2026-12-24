import { expect, it } from 'vitest'
import { pairedPeerFingerprint } from './paired-peer-fingerprint'
import { BridgeInitHostSchema } from '../../mobile-web-shell/bridge/protocol/bridge-init-host'

it('preserves the native key identity in credential-free bridge host data', () => {
  const key = 'mt1RN5NZVzOzfULPE4FZDgLGFf54JQ0xpH5Rph3vqW8='
  const peer = 'BXEzAxQuGWSoZbxzTil8XiHn8N5i34kEujby8z2gWA4'
  const host = { id: 'seed', name: 'Seed', endpoint: 'ws://seed', lastConnected: 1 }
  expect(pairedPeerFingerprint(key)).toBe(peer)
  expect(pairedPeerFingerprint(key.slice(0, -1))).toBe(peer)
  expect(
    BridgeInitHostSchema.parse({
      ...host,
      pairedPeerFingerprint: pairedPeerFingerprint(key),
      publicKeyB64: key,
      deviceToken: 'fixture-token'
    })
  ).toEqual({ ...host, pairedPeerFingerprint: peer })
  expect(BridgeInitHostSchema.parse(host).pairedPeerFingerprint).toBeUndefined()
  expect(BridgeInitHostSchema.parse({ ...host, pairedPeerFingerprint: '?' })).toEqual(host)
  expect(pairedPeerFingerprint('invalid-key')).toBeUndefined()
})
