// The relaying desktop's own device list can't be read: one grant sync serves every client, so its
// refusal is worded per client. A phone keeps its text; a paired desktop client is told it is the
// computer relaying the connection (not the server, nor itself) that can't read its devices.
import { describe, expect, it } from 'vitest'
import { RemoteRuntimeClientError } from '../../../shared/remote-runtime/remote-runtime-client-error'
import {
  UnreadableRelayedDevicesError,
  unreadableRelayedDevicesMessage,
  type DelegatedPhoneGrantCache
} from './delegated-phone-grant-cache'
import type { MobileDesktopRelayHost, MobileDesktopRelayHosts } from './mobile-desktop-relay-hosts'
import type { RelayLink } from './mobile-desktop-relay-link'
import { relayRefusalCode } from './relayed-access-refusal'
import { RuntimeClientHostWatch } from './runtime-client-host-watch'

async function openRefusal(
  delegatedScope?: 'runtime',
  refusal: Error = new UnreadableRelayedDevicesError(unreadableRelayedDevicesMessage('phone')),
  isOwnWslHost: () => Promise<boolean> = async () => true
): Promise<unknown> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: grantForOpen reads only these members.
  const hosts = {
    isOwnWslHost,
    onStatusChanged: () => () => {},
    onCatalogChanged: () => () => {}
  } as unknown as MobileDesktopRelayHosts
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: grantForOpen calls only get.
  const grants = {
    get: async () => {
      throw refusal
    }
  } as unknown as DelegatedPhoneGrantCache
  const watch = new RuntimeClientHostWatch({ hosts }, new Map(), grants, () => {})
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: grantForOpen reads only the phone and setup.
  const link = {
    environmentId: 'server',
    phone: { connectionId: 'c1', deviceId: 'd1', delegatedScope },
    setup: { within: <T>(promise: Promise<T>) => promise }
  } as unknown as RelayLink
  const host: MobileDesktopRelayHost = {
    environmentId: 'server',
    fence: 'fence',
    pairing: { v: 2, endpoint: 'ws://127.0.0.1:1', deviceToken: 't', publicKeyB64: 'k' }
  }
  return watch
    .grantForOpen(link, host, () => true)
    .then(
      () => null,
      (error: RemoteRuntimeClientError) => [
        relayRefusalCode(error, 'terminal.multiplex'),
        error.message
      ]
    )
}

describe('a relayed open whose desktop cannot read its own device list', () => {
  it('keeps the phone’s text', async () => {
    expect(await openRefusal()).toEqual([
      'remote_runtime_unavailable',
      'This computer cannot read its paired phones right now.'
    ])
  })

  it('tells a paired desktop client the computer relaying the connection cannot read them', async () => {
    expect(await openRefusal('runtime')).toEqual([
      'remote_runtime_unavailable',
      'The computer relaying this connection cannot read its paired devices right now.'
    ])
  })

  it('passes any other refusal to a desktop client unchanged', async () => {
    const timeout = new RemoteRuntimeClientError(
      'remote_runtime_unavailable',
      'The server did not answer in time.'
    )
    expect(await openRefusal('runtime', timeout)).toEqual([
      'remote_runtime_unavailable',
      'The server did not answer in time.'
    ])
  })
})

describe('a relayed open whose desktop cannot read its own host list', () => {
  it('refuses a paired desktop client retryably, unlike a host that is not its own', async () => {
    const unread = await openRefusal('runtime', undefined, () => Promise.reject(new Error('EBUSY')))
    expect(unread).toMatchObject(['remote_runtime_unavailable', expect.any(String)])
    const notOwn = await openRefusal('runtime', undefined, async () => false)
    expect(notOwn).toMatchObject(['forbidden', expect.any(String)])
  })
})
