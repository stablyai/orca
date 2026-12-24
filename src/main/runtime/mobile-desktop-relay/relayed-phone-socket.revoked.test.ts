// A host that revokes a relayed client's token is reported to that client as revoking it: a phone
// as a phone, a paired desktop client as a computer (a refactor once left "this link.phone").
import { describe, expect, it, vi } from 'vitest'
import { RemoteRuntimeClientError } from '../../../shared/remote-runtime/remote-runtime-client-error'
import type { MobileDesktopRelayHost } from './mobile-desktop-relay-hosts'

vi.mock('../../../shared/remote-runtime/remote-runtime-passthrough-socket', () => ({
  openRemoteRuntimePassthroughSocket: async () => {
    throw new RemoteRuntimeClientError('unauthorized', 'revoked')
  }
}))
vi.mock('../../../shared/remote-runtime/pairing/paired-runtime-connection', () => ({
  pairedRuntimeConnectionFromOffer: () => ({})
}))

const { openRelayedPhoneSocket } = await import('./relayed-phone-socket')
const { RelayLink } = await import('./mobile-desktop-relay-link')
const { relayRefusalCode } = await import('./relayed-access-refusal')

async function revocation(delegatedScope?: 'runtime'): Promise<RemoteRuntimeClientError> {
  const host: MobileDesktopRelayHost = {
    environmentId: 'wsl-1',
    fence: '1\0rt_host',
    pairing: { v: 2, endpoint: 'ws://127.0.0.1:6769', deviceToken: 'tok', publicKeyB64: 'pub' }
  }
  const link = new RelayLink(
    host.environmentId,
    {
      ...(delegatedScope ? { delegatedScope } : {}),
      connectionId: 'conn-1',
      deviceId: 'device-1',
      deviceToken: 'device-token',
      clientCapabilities: () => [],
      reply: () => {},
      sendBinary: () => true
    },
    () => 1,
    // Never opened here: only the socket refusal below is under test.
    () => new Promise(() => {})
  )
  const refused = new Set<string>()
  const opened = openRelayedPhoneSocket(
    link,
    host,
    { token: 't', deviceId: 'host-device-1' },
    { refused },
    () => true,
    () => {}
  )
  await expect(opened).rejects.toBeInstanceOf(RemoteRuntimeClientError)
  expect(refused.size).toBe(1)
  return opened.then(
    () => {
      throw new Error('opened')
    },
    (error: RemoteRuntimeClientError) => error
  )
}

describe('a relayed client whose host revoked its token', () => {
  it('is told the server revoked this phone', async () => {
    expect((await revocation()).message).toBe('The server revoked this phone.')
  })

  it('is told, on a paired desktop client, the server revoked this computer', async () => {
    const revoked = await revocation('runtime')
    expect(revoked.message).toBe('The server revoked this computer.')
    // Its terminals must stop retrying; elsewhere `forbidden` reads as a phone-scope pairing.
    expect(relayRefusalCode(revoked, 'terminal.multiplex')).toBe('forbidden')
    expect(relayRefusalCode(revoked, 'status.get')).toBe('remote_runtime_unavailable')
  })
})
