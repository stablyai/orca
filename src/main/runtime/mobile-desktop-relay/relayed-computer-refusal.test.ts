// A paired computer's terminals stop retrying once access is gone; its other calls stay retryable.
import { expect, it, vi } from 'vitest'
import { RemoteRuntimeClientError } from '../../../shared/remote-runtime/remote-runtime-client-error'
import type { DelegatedPhoneGrantCache } from './delegated-phone-grant-cache'
import type { MobileDesktopRelayHost, MobileDesktopRelayHosts } from './mobile-desktop-relay-hosts'
import { RelayLink } from './mobile-desktop-relay-link'
import { relayRefusalCode } from './relayed-access-refusal'
import { openRelayedPhoneSocket } from './relayed-phone-socket'
import { RuntimeClientHostWatch } from './runtime-client-host-watch'

vi.mock('../../../shared/remote-runtime/remote-runtime-passthrough-socket', () => ({
  openRemoteRuntimePassthroughSocket: async () => {
    throw new RemoteRuntimeClientError('unauthorized', 'revoked')
  }
}))
vi.mock('../../../shared/remote-runtime/pairing/paired-runtime-connection', () => ({
  pairedRuntimeConnectionFromOffer: () => ({})
}))

const host: MobileDesktopRelayHost = {
  environmentId: 'wsl-1',
  fence: '1\0rt_host',
  pairing: { v: 2, endpoint: 'ws://127.0.0.1:6769', deviceToken: 'tok', publicKeyB64: 'pub' }
}

function computerLink(): RelayLink {
  return new RelayLink(
    host.environmentId,
    {
      delegatedScope: 'runtime',
      connectionId: 'conn-1',
      deviceId: 'device-1',
      deviceToken: 'device-token',
      clientCapabilities: () => [],
      reply: () => {},
      sendBinary: () => true
    },
    () => 1,
    // Never opened here: only the refusals are under test.
    () => new Promise(() => {})
  )
}

function openRevoked(): Promise<unknown> {
  return openRelayedPhoneSocket(
    computerLink(),
    host,
    { token: 't', deviceId: 'host-device-1' },
    { refused: new Set() },
    () => true,
    () => {}
  )
}

function openHostNotItsOwn(): Promise<unknown> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the refusal reads only these members.
  const hosts = {
    isOwnWslHost: async () => false,
    onStatusChanged: () => () => {},
    onCatalogChanged: () => () => {}
  } as unknown as MobileDesktopRelayHosts
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: refused before any grant is asked for.
  const grants = {} as DelegatedPhoneGrantCache
  return new RuntimeClientHostWatch({ hosts }, new Map(), grants, () => {}).grantForOpen(
    computerLink(),
    host,
    () => true
  )
}

it.each([
  ['the host revoked it', openRevoked],
  ['the host is not one of the computer’s own', openHostNotItsOwn]
])('answers only a terminal request `forbidden` when %s', async (_why, open) => {
  const error = await open().catch((refusal: unknown) => refusal)
  if (!(error instanceof RemoteRuntimeClientError)) {
    throw new Error('the open was not refused')
  }
  expect(relayRefusalCode(error, 'terminal.multiplex')).toBe('forbidden')
  expect(relayRefusalCode(error, 'status.get')).toBe('remote_runtime_unavailable')
})
