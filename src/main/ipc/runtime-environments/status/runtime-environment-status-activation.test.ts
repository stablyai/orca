import { expect, it, vi } from 'vitest'
import { createEnvironmentFromPairingOffer } from '#shared/remote-runtime/host-catalog/runtime-environments'
import {
  getRuntimeEnvironmentStatusSnapshot,
  retireRuntimeEnvironmentStatusOwner
} from '../connections/runtime-environment-request-connections'
import {
  clearRuntimeEnvironmentManualDisconnect,
  markRuntimeEnvironmentManuallyDisconnected
} from '../connectivity/runtime-environment-manual-disconnect'
import { createSavedRuntimeEnvironmentStatusActivator } from './runtime-environment-status-activation'
import { onRuntimeEnvironmentStatusPublished } from './runtime-environment-status-owner'

const server = createEnvironmentFromPairingOffer({
  id: 'offline',
  name: 'Offline',
  now: 1,
  offer: {
    v: 2,
    endpoint: 'wss://demo.example/runtime',
    publicKeyB64: Buffer.alloc(32).toString('base64'),
    deviceToken: 'fixture'
  }
})

const connecting = { ...server, id: 'connecting' }

vi.mock('#shared/remote-runtime/host-store/runtime-environment-store', () => ({
  listEnvironments: async () => [server, connecting],
  resolveEnvironment: async (_path: string, id: string) => {
    if (id === connecting.id) {
      // Connect lifts the hold during lookup, before the SSH handshake finishes.
      clearRuntimeEnvironmentManualDisconnect(id)
      return connecting
    }
    return server
  }
}))

it('reports a held server as disconnected without racing a concurrent Connect', async () => {
  const activator = createSavedRuntimeEnvironmentStatusActivator(
    () => 'fixture',
    () => true
  )
  markRuntimeEnvironmentManuallyDisconnected(server.id)
  markRuntimeEnvironmentManuallyDisconnected(connecting.id)
  const published = new Set<string>()
  const unsubscribe = onRuntimeEnvironmentStatusPublished((snapshot) => {
    published.add(snapshot.environmentId)
  })
  try {
    await activator.activate()
    await activator.activate({ onlyNew: true })
    expect(published.has(server.id)).toBe(true)
    expect(published.has(connecting.id)).toBe(false)
    expect(getRuntimeEnvironmentStatusSnapshot(server.id)).toMatchObject({
      retired: true,
      transport: 'disconnected',
      checkedAt: 0
    })
  } finally {
    unsubscribe()
    for (const host of [server, connecting]) {
      clearRuntimeEnvironmentManualDisconnect(host.id)
      retireRuntimeEnvironmentStatusOwner(host.id)
    }
  }
})
