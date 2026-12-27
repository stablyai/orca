import { expect, it, vi } from 'vitest'
import type { RemoteRuntimeSharedControlConnectionOptions } from '../../../../shared/remote-runtime/control/remote-runtime-shared-control-types'
import { relayedWslHostConnection } from './relayed-wsl-host-connection'
import { mayRelayedWslHostBeIdle, noteRelayedWslHostsListed } from './relayed-wsl-host-idle-marks'

const socket = vi.hoisted((): { options: RemoteRuntimeSharedControlConnectionOptions } => ({
  options: {}
}))
vi.mock(
  '../../../../shared/remote-runtime/control/remote-runtime-shared-control-connection',
  () => ({
    RemoteRuntimeSharedControlConnection: class {
      constructor(_connection: unknown, options: RemoteRuntimeSharedControlConnectionOptions) {
        socket.options = options
      }
    }
  })
)

it('trusts no list from before the socket to its computer closed', () => {
  const host = { pairedEnvironmentId: 'windows', hostEnvironmentId: 'wsl:Ubuntu' }
  relayedWslHostConnection('windows', {
    endpoint: 'ws://127.0.0.1:1',
    credential: { kind: 'token', deviceToken: 'token' },
    hostPublicKeyB64: 'key'
  })
  noteRelayedWslHostsListed('windows', [])
  expect(mayRelayedWslHostBeIdle(host)).toBe(false)

  socket.options.onSocketClosed?.({
    cause: 'socket_close',
    errorCode: null,
    closeCode: 1006,
    state: 'ready',
    lastRttMs: null,
    socketUptimeMs: null,
    readyUptimeMs: null,
    reconnectAttempt: 0,
    pendingRequestCount: 0,
    subscriptionCount: 0
  })
  expect(mayRelayedWslHostBeIdle(host)).toBe(true)

  noteRelayedWslHostsListed('windows', [])
  expect(mayRelayedWslHostBeIdle(host)).toBe(false)
})
