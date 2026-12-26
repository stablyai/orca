import { beforeEach, expect, it, vi } from 'vitest'
import type { sendRemoteRuntimeRequestOnSocket } from '../../../shared/remote-runtime/requests/remote-runtime-request-socket'
import { ORCAD_MIGRATION_CATALOG_RUNTIME_CAPABILITY } from '../../../shared/remote-runtime/protocol/orcad-runtime-capabilities'
import { enableWslHostAutomations } from './wsl-host-automation-enable'

const host = vi.hoisted(() => ({ servers: [''], enabled: false }))

vi.mock('./wsl-host-service-instance', () => ({
  getWslHostService: () => ({
    recordForEnvironment: async () => ({}),
    ensureForRuntimeCall: async () => {}
  })
}))
vi.mock('../../../shared/remote-runtime/host-store/runtime-environment-store', () => ({
  resolveEnvironment: async () => ({ id: 'wsl:Ubuntu', runtimeId: 'stopped-server' })
}))
vi.mock('../../../shared/remote-runtime/host-catalog/runtime-environments', () => ({
  getPreferredPairingOffer: () => ({
    v: 2,
    endpoint: 'ws://127.0.0.1:6768',
    deviceToken: 'token',
    publicKeyB64: Buffer.alloc(32, 7).toString('base64')
  })
}))
vi.mock('../../../shared/remote-runtime/requests/remote-runtime-request-socket', () => ({
  sendRemoteRuntimeRequestOnSocket: async (
    ...[, method, , , , validateStatus]: Parameters<typeof sendRemoteRuntimeRequestOnSocket>
  ) => {
    const _meta = { runtimeId: host.servers.shift()! }
    const capabilities = [ORCAD_MIGRATION_CATALOG_RUNTIME_CAPABILITY]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the check reads only these members.
    validateStatus?.({ id: 'status', ok: true, result: { capabilities }, _meta } as never)
    host.enabled ||= method === 'automation.update'
    return {
      id: method,
      ok: true,
      result: { automation: { enabled: host.enabled, updatedAt: 1 } },
      _meta
    }
  }
}))

const turnOn = () =>
  enableWslHostAutomations('/data', 'wsl:Ubuntu', [{ id: 'nightly', updatedAt: 1 }])

beforeEach(() => {
  host.enabled = false
})

it('turns a moved automation on at the server a restart started, whose id is not saved yet', async () => {
  host.servers = ['started-server', 'started-server']
  await turnOn()
  expect(host.enabled).toBe(true)
})

it('stops when another server answers between the read and the change', async () => {
  host.servers = ['started-server', 'another-server']
  await expect(turnOn()).rejects.toThrow('orcad_migration_destination_runtime_mismatch')
  expect(host.enabled).toBe(false)
})
