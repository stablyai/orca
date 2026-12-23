// A paired machine reached over Relay has only a `relay:` pseudo-address: its relayed-host socket
// must dial its Relay link, never that address directly; a direct pairing dials its endpoint.
import { expect, it, vi } from 'vitest'
import type { PairedRuntimeConnection } from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { runtimeRelayEndpoint } from '../../../../shared/remote-runtime/pairing/runtime-relay-endpoint'
import type { RemoteRuntimeSharedControlConnectionOptions } from '../../../../shared/remote-runtime/control/remote-runtime-shared-control-types'
import { MOBILE_RELAY_HOST_ROWS_CHANGED_EVENT_RUNTIME_CAPABILITY } from '../../../../shared/remote-runtime/relay/mobile-desktop-relay-contract'

const { built } = vi.hoisted(() => {
  const options: RemoteRuntimeSharedControlConnectionOptions[] = []
  return { built: options }
})
vi.mock(
  '../../../../shared/remote-runtime/control/remote-runtime-shared-control-connection',
  () => ({
    RemoteRuntimeSharedControlConnection: class {
      constructor(_connection: unknown, options: RemoteRuntimeSharedControlConnectionOptions) {
        built.push(options)
      }
      close(): void {}
    }
  })
)

const {
  beginRelayedWslHostListRead,
  closeRelayedWslHostConnection,
  onRelayedWslHostListStale,
  relayedWslHostConnection,
  relistRelayedWslHostsOnNextReady
} = await import('./relayed-wsl-host-connection')

const credential = { kind: 'token' as const, deviceToken: 'device-token' }
const relayPairing: PairedRuntimeConnection = {
  endpoint: runtimeRelayEndpoint({
    v: 1,
    directorUrl: 'https://relay.test',
    cellUrl: 'https://cell.test',
    assignmentEpoch: 1,
    relayHostId: 'H'.repeat(16),
    e2eeFraming: 2,
    inviteToken: 'I'.repeat(43),
    inviteExpiresAt: 4_102_444_800_000
  }),
  hostPublicKeyB64: btoa('k'.repeat(32)),
  pairedDeviceId: 'device-1',
  credential
}
const directPairing: PairedRuntimeConnection = {
  endpoint: 'ws://192.168.1.20:6768',
  hostPublicKeyB64: btoa('k'.repeat(32)),
  pairedDeviceId: 'device-2',
  credential
}

it('dials a Relay-paired machine over its Relay link, and a direct one directly, with channels', () => {
  relayedWslHostConnection('windows-over-relay', relayPairing)
  relayedWslHostConnection('windows-on-lan', directPairing)
  expect(built).toHaveLength(2)
  expect(built[0]).toMatchObject({ binaryChannels: true })
  expect(built[0]!.openChannel).toBeTypeOf('function')
  expect(built[1]).toMatchObject({ binaryChannels: true })
  expect(built[1]!.openChannel).toBeUndefined()
})

// The machine keeps announcing relayHostsChanged only while a reader that hears it holds its
// watch; without it, a host started or idled minutes after the last list read is never announced.
it('holds the machine’s host-list watch, so it announces each WSL host starting or sleeping', () => {
  relayedWslHostConnection('windows-holder', directPairing)
  expect(built.at(-1)!.clientCapabilities).toContain(
    MOBILE_RELAY_HOST_ROWS_CHANGED_EVENT_RUNTIME_CAPABILITY
  )
})

// Its hold lives on one socket: after a reconnect the window reads the list on the new one, and a
// list read that failed is retried once the next socket is ready, never on a timer.
it('asks for a list read on each reconnected socket, and on the next one after a failed read', () => {
  const stale = vi.fn()
  onRelayedWslHostListStale(stale)
  relayedWslHostConnection('windows-reconnects', directPairing)
  const ready = built.at(-1)!.onReady!
  ready()
  expect(stale).not.toHaveBeenCalled()
  ready()
  expect(stale).toHaveBeenCalledWith('windows-reconnects')

  stale.mockClear()
  relayedWslHostConnection('windows-first-read-failed', directPairing)
  relistRelayedWslHostsOnNextReady('windows-first-read-failed')
  built.at(-1)!.onReady!()
  expect(stale).toHaveBeenCalledTimes(1)
  expect(stale).toHaveBeenCalledWith('windows-first-read-failed')
})

// A list read that dialled the socket goes out on it once ready: a second read would repeat with
// every drop of a socket that keeps authenticating and closing.
it('asks for no extra read on a ready socket a list read is already waiting on', () => {
  const stale = vi.fn()
  onRelayedWslHostListStale(stale)
  relayedWslHostConnection('windows-flapping', directPairing)
  const ready = built.at(-1)!.onReady!
  ready()
  const endRead = beginRelayedWslHostListRead('windows-flapping')
  ready()
  ready()
  expect(stale).not.toHaveBeenCalled()
  endRead()
  ready()
  expect(stale).toHaveBeenCalledTimes(1)
})

it('forgets a failed read’s retry when the machine’s socket is closed', () => {
  const stale = vi.fn()
  onRelayedWslHostListStale(stale)
  relistRelayedWslHostsOnNextReady('windows-closed')
  closeRelayedWslHostConnection('windows-closed')
  relayedWslHostConnection('windows-closed', directPairing)
  built.at(-1)!.onReady!()
  expect(stale).not.toHaveBeenCalled()
})
