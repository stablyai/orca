import { describe, expect, it } from 'vitest'
import { encodePairingOffer } from '../../../../shared/remote-runtime/pairing/pairing'
import { verifyAndAddRuntimeEnvironmentFromPairingCode } from './runtime-environment-pairing-verification'

// Port 1 refuses connections, so a link the loopback gate admits fails at connect instead.
const loopbackLink = encodePairingOffer({
  v: 2,
  endpoint: 'ws://127.0.0.1:1',
  deviceToken: 'device-token',
  publicKeyB64: `${'A'.repeat(43)}=`,
  scope: 'runtime'
})

describe('verifyAndAddRuntimeEnvironmentFromPairingCode loopback gate', () => {
  it('refuses a loopback link before dialing unless the user names a route', async () => {
    const add = (loopbackRoute?: 'ssh-tunnel' | 'this-computer') =>
      verifyAndAddRuntimeEnvironmentFromPairingCode('/nonexistent', {
        name: 'Server',
        pairingCode: loopbackLink,
        loopbackRoute
      })

    await expect(add()).resolves.toMatchObject({
      ok: false,
      message: 'This access link points back to this device.'
    })
    for (const route of ['this-computer', 'ssh-tunnel'] as const) {
      await expect(add(route)).resolves.toMatchObject({
        ok: false,
        kind: 'host-unreachable',
        message: expect.stringContaining('Cannot reach Orca at 127.0.0.1:1')
      })
    }
  })
})
