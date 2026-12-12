// The WSL host's side: a paired desktop/web client relayed through the Windows desktop is a
// delegated child of scope runtime under that desktop's own pairing, minted only by it, and gone
// with it.
import '../dispatch/testing/unused-default-rpc-methods.test-fixture'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import { callerScopeOf } from './pairing/device-principal'
import { droppedDelegatedPhones } from './pairing/delegated-mobile-devices'
import { EPHEMERAL_DEVICE_IDLE_MS } from './pairing/ephemeral-device-rows'
import { OrcaRuntimeRpcServer } from './runtime-rpc'

const wslOrcad = vi.hoisted(() => ({ is: true }))
vi.mock('./pairing/wsl-orcad-runtime-children', () => ({
  hostsRuntimeChildren: () => wslOrcad.is
}))
beforeEach(() => {
  wslOrcad.is = true
})

const client = {
  phoneKey: 'laptop-on-windows',
  name: 'Laptop via Windows',
  scope: 'runtime' as const
}
const phone = { phoneKey: 'phone-on-windows', name: 'Pixel via Windows' }

function wslHost() {
  const server = new OrcaRuntimeRpcServer({
    runtime: new OrcaRuntimeService(),
    methods: [],
    userDataPath: mkdtempSync(join(tmpdir(), 'delegated-runtime-devices-'))
  })
  server['loadPairingIdentity']()
  const registry = server['deviceRegistry']!
  const windows = registry.addDevice('Windows desktop', 'runtime')
  registry.updateLastSeen(windows.deviceId)
  const sync = (parentDeviceId: string, phones: (typeof client | typeof phone)[]) =>
    server['syncDelegatedMobileDevices'](parentDeviceId, phones)
  return { server, registry, windows, sync }
}

describe('a relayed desktop/web client on the WSL host', () => {
  it('is a runtime child of the desktop pairing, with none of its grants', () => {
    const { registry, windows, sync } = wslHost()
    const { devices } = sync(windows.deviceId, [phone, client])
    const child = registry.getDevice(devices[1]!.deviceId)!
    expect(child).toMatchObject({
      scope: 'runtime',
      parentDeviceId: windows.deviceId
    })
    expect(registry.getDevice(devices[0]!.deviceId)?.scope).toBe('mobile')
    expect(registry.validateToken(devices[1]!.token)?.deviceId).toBe(child.deviceId)
    // No pairing-admin or desktop-control reaches it.
    expect(callerScopeOf(child)).toEqual({
      kind: 'runtime-paired',
      grants: []
    })
  })

  it('is never minted by a phone, nor by a runtime child', () => {
    const { server, registry, windows, sync } = wslHost()
    const ownPhone = registry.addDevice('Phone', 'mobile')
    expect(registry.upsertDelegatedMobileDevices(ownPhone, [client])).toEqual([])
    expect(() => sync(ownPhone.deviceId, [client])).toThrow('delegated_device_parent_unavailable')

    const [child] = sync(windows.deviceId, [client]).devices
    const childRow = registry.getDevice(child!.deviceId)!
    expect(registry.upsertDelegatedMobileDevices(childRow, [client, phone])).toEqual([])
    expect(() => sync(childRow.deviceId, [client])).toThrow('delegated_device_parent_unavailable')
    // Its socket gets no sync context at all.
    expect(
      server['pairedDeviceContext'](childRow, undefined, undefined).delegatedMobileDevices
    ).toBeUndefined()
    expect(registry.listDevices().filter((d) => d.parentDeviceId === childRow.deviceId)).toEqual([])
  })

  it('is revoked with the desktop pairing that minted it', () => {
    const { server, registry, windows, sync } = wslHost()
    const [child] = sync(windows.deviceId, [client]).devices
    expect(registry.validateToken(child!.token)).not.toBeNull()

    expect(server.revokeRuntimeAccess(windows.deviceId)).toBe(true)

    expect(registry.getDevice(child!.deviceId)).toBeNull()
    expect(registry.validateToken(child!.token)).toBeNull()
  })

  it('is dropped once the desktop stops listing it, and never changes scope in place', () => {
    const { registry, windows, sync } = wslHost()
    const [child] = sync(windows.deviceId, [client]).devices
    // Revoked on the Windows desktop: its next sync omits the client.
    sync(windows.deviceId, [phone])
    expect(registry.getDevice(child!.deviceId)).toBeNull()

    // The same key asked as a phone is a new mobile row; the runtime one is dropped, not narrowed.
    const [again] = sync(windows.deviceId, [client]).devices
    const [asPhone] = sync(windows.deviceId, [
      { phoneKey: client.phoneKey, name: client.name }
    ]).devices
    expect(asPhone!.deviceId).not.toBe(again!.deviceId)
    expect(registry.getDevice(again!.deviceId)).toBeNull()
    expect(registry.getDevice(asPhone!.deviceId)?.scope).toBe('mobile')
    expect(
      droppedDelegatedPhones(registry.listDevices(), windows.deviceId, [client], undefined).map(
        (d) => d.deviceId
      )
    ).toEqual([asPhone!.deviceId])
  })

  it('is minted only by an orcad deployed in WSL; any other host drops it', () => {
    const { registry, windows, sync } = wslHost()
    const [child] = sync(windows.deviceId, [client]).devices
    wslOrcad.is = false
    const { devices } = sync(windows.deviceId, [phone, client])
    expect(devices.map((device) => device.phoneKey)).toEqual([phone.phoneKey])
    expect(registry.getDevice(child!.deviceId)).toBeNull()
  })

  it('is never minted by a session-only key or over a browser tab’s socket', () => {
    const { server, registry, windows, sync } = wslHost()
    const tab = registry.forkDeviceKey(
      windows.deviceId,
      Buffer.alloc(32, 2).toString('base64'),
      'Browser tab',
      { ephemeral: true }
    )
    expect(() => sync(tab.deviceId, [client])).toThrow('delegated_device_parent_unavailable')
    expect(registry.upsertDelegatedMobileDevices(tab, [client, phone])).toEqual([])
    expect(server['pairedDeviceContext'](tab, undefined, undefined).delegatedMobileDevices).toBe(
      undefined
    )
    // The desktop's own row over a socket whose upgrade carried an Origin is a browser too.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the gate reads only the socket's transport.
    const browserSocket = { transport: { transport: 'direct', hasUpgradeOrigin: true } } as never
    expect(
      server['pairedDeviceContext'](windows, browserSocket, undefined).delegatedMobileDevices
    ).toBeUndefined()
    expect(
      server['pairedDeviceContext'](windows, undefined, undefined).delegatedMobileDevices
    ).toBeDefined()
    // Nothing hangs off the session-only key, so pruning it leaves no child behind.
    expect(registry.listDevices().filter((d) => d.parentDeviceId === tab.deviceId)).toEqual([])
    expect(
      registry.pruneIdleEphemeralDevices(tab.lastSeenAt + EPHEMERAL_DEVICE_IDLE_MS + 1, () => false)
    ).toEqual([tab.deviceId])
    expect(registry.listDevices().filter((d) => d.parentDeviceId !== undefined)).toEqual([])
  })
})
