// The Windows desktop's side of a relayed desktop/web client: listed only for the WSL host it
// reached, sent only to hosts that mint runtime children, and dropped there once revoked here.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { removeTreeSync } from '../../../shared/file-write/windows-transient-lock-removal'
import {
  DELEGATED_MOBILE_DEVICE_SYNC_METHOD,
  DELEGATED_MOBILE_DEVICES_RUNTIME_CAPABILITY,
  DELEGATED_RUNTIME_DEVICES_RUNTIME_CAPABILITY,
  DelegatedMobileDeviceSyncParamsSchema,
  type DelegatedPhone
} from '../../../shared/remote-runtime/pairing/delegated-mobile-device-contract'
import { PAIRING_OFFER_VERSION } from '../../../shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import { DeviceRegistry } from '../rpc/server/pairing/device-registry'
import { RelayedRuntimeClients } from './relayed-runtime-clients'
import { DelegatedPhoneGrantCache } from './delegated-phone-grant-cache'
import { relayedGrantOf } from './delegated-phone-grants'
import type { MobileDesktopRelayHost, MobileDesktopRelayHosts } from './mobile-desktop-relay-hosts'
import { RelayedPhoneServers } from './relayed-phone-servers'

const dirs: string[] = []
afterEach(() => dirs.splice(0).forEach((dir) => removeTreeSync(dir)))
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-relayed-runtime-clients-'))
  dirs.push(dir)
  return dir
}

const wslHost: MobileDesktopRelayHost = {
  environmentId: 'wsl-ubuntu',
  fence: 'fence',
  pairing: {
    v: PAIRING_OFFER_VERSION,
    endpoint: 'ws://127.0.0.1:1',
    deviceToken: 't',
    publicKeyB64: 'k'
  }
}

/** The Windows desktop: its registry, the clients it relayed, and one WSL host (old or new). */
function windowsDesktop(hostMintsRuntimeChildren: boolean, userData = tempDir()) {
  const registry = new DeviceRegistry(userData)
  const phone = registry.addDevice('Pixel', 'mobile')
  registry.updateLastSeen(phone.deviceId)
  const laptop = registry.addDevice('Laptop', 'runtime')
  const clients = new RelayedRuntimeClients()
  const synced: DelegatedPhone[][] = []
  let statusChanged: Parameters<MobileDesktopRelayHosts['onStatusChanged']>[0] = () => {}
  const hosts: MobileDesktopRelayHosts = {
    list: () => ({
      environments: [],
      statusByEnvironmentId: new Map(),
      sshTargetLabels: new Map(),
      sshConnectionStates: new Map()
    }),
    resolve: async () => wslHost,
    call: async (_host, method, params) => {
      const meta = { runtimeId: 'wsl-runtime' }
      if (method === 'status.get') {
        const capabilities: string[] = [DELEGATED_MOBILE_DEVICES_RUNTIME_CAPABILITY]
        if (hostMintsRuntimeChildren) {
          capabilities.push(DELEGATED_RUNTIME_DEVICES_RUNTIME_CAPABILITY)
        }
        return { id: 'r', ok: true, result: { capabilities }, _meta: meta }
      }
      expect(method).toBe(DELEGATED_MOBILE_DEVICE_SYNC_METHOD)
      const sent = DelegatedMobileDeviceSyncParamsSchema.parse(params).phones
      synced.push(sent)
      const devices = sent.map((entry) => ({
        phoneKey: entry.phoneKey,
        deviceId: `host-${entry.phoneKey}`,
        token: `token-${entry.phoneKey}`
      }))
      return { id: 'r', ok: true, result: { devices }, _meta: meta }
    },
    hostsBrowserPage: () => false,
    onEnvironmentRetired: () => () => {},
    onStatusChanged: (listener) => {
      statusChanged = listener
      return () => {}
    },
    watchChanges: () => ({ close: () => {}, current: () => false })
  }
  // As RuntimeRpcPairing lists them: phones first, then clients relayed to that host.
  const listPhones = (environmentId: string): DelegatedPhone[] => [
    { phoneKey: phone.deviceId, name: 'Pixel via Windows' },
    ...clients.listFor(environmentId, registry.listDevices(), 'Windows')
  ]
  const cache = new DelegatedPhoneGrantCache(hosts, listPhones, new RelayedPhoneServers(userData))
  // WSL's bulk status call: no contact, as when a WSL host turns ready.
  const wslStatusesChanged = () => statusChanged()
  return {
    registry,
    phone,
    laptop,
    clients,
    synced,
    cache,
    listPhones,
    userData,
    wslStatusesChanged
  }
}

describe('relayed desktop/web client grants', () => {
  it('asks a WSL host for a runtime child only for the host the client reached', async () => {
    const desktop = windowsDesktop(true)
    expect(desktop.listPhones('wsl-ubuntu')).toHaveLength(1)
    desktop.clients.add('wsl-ubuntu', desktop.laptop.deviceId, false, 'socket-1')
    expect(desktop.listPhones('other-server')).toHaveLength(1)

    const grants = await desktop.cache.get(wslHost, desktop.laptop.deviceId)
    expect(desktop.synced.at(-1)).toEqual([
      { phoneKey: desktop.phone.deviceId, name: 'Pixel via Windows' },
      {
        phoneKey: desktop.laptop.deviceId,
        name: 'Laptop via Windows',
        scope: 'runtime'
      }
    ])
    expect(
      relayedGrantOf(grants, {
        deviceId: desktop.laptop.deviceId,
        delegatedScope: 'runtime'
      }).grant
    ).toEqual({
      deviceId: `host-${desktop.laptop.deviceId}`,
      token: `token-${desktop.laptop.deviceId}`
    })
  })

  it('sends an older host phones only, and tells the client that host needs an update', async () => {
    const desktop = windowsDesktop(false)
    desktop.clients.add('wsl-ubuntu', desktop.laptop.deviceId, false, 'socket-1')
    const grants = await desktop.cache.get(wslHost, desktop.laptop.deviceId)
    // An older host's strict params would refuse `scope`, and with it the phones' sync.
    expect(desktop.synced.at(-1)).toEqual([
      { phoneKey: desktop.phone.deviceId, name: 'Pixel via Windows' }
    ])
    expect(() =>
      relayedGrantOf(grants, {
        deviceId: desktop.laptop.deviceId,
        delegatedScope: 'runtime'
      })
    ).toThrow('needs an Orca update')
    // Phones are unaffected.
    expect(relayedGrantOf(grants, { deviceId: desktop.phone.deviceId }).grant.token).toBe(
      `token-${desktop.phone.deviceId}`
    )
  })

  it('tells a desktop client it, not a phone, is the device the host does not accept', async () => {
    const desktop = windowsDesktop(true)
    desktop.clients.add('wsl-ubuntu', desktop.laptop.deviceId, false, 'socket-1')
    const grants = await desktop.cache.get(wslHost, desktop.laptop.deviceId)
    expect(() =>
      relayedGrantOf(grants, { deviceId: 'unpaired-mac', delegatedScope: 'runtime' })
    ).toThrow(/^The server does not accept this computer\.$/)
    expect(() => relayedGrantOf(grants, { deviceId: 'unpaired-phone' })).toThrow(
      /^The server does not accept this phone\.$/
    )
  })

  it('drops the client’s runtime child on the host once the client is revoked here', async () => {
    const desktop = windowsDesktop(true)
    desktop.clients.add('wsl-ubuntu', desktop.laptop.deviceId, false, 'socket-1')
    await desktop.cache.get(wslHost, desktop.laptop.deviceId)
    expect(desktop.synced).toHaveLength(1)

    expect(desktop.registry.removeDevice(desktop.laptop.deviceId)).toBe(true)
    desktop.cache.phonesChanged()

    await vi.waitFor(() => expect(desktop.synced).toHaveLength(2))
    expect(desktop.synced[1]!.map((entry) => entry.phoneKey)).toEqual([desktop.phone.deviceId])
  })

  it('drops the child once the client’s last connection closes', async () => {
    const desktop = windowsDesktop(true)
    const { clients, laptop } = desktop
    clients.add('wsl-ubuntu', laptop.deviceId, false, 'socket-1')
    clients.add('wsl-ubuntu', laptop.deviceId, false, 'socket-2')
    await desktop.cache.get(wslHost, laptop.deviceId)

    expect(clients.dropConnection('socket-1')).toBe(false)
    expect(clients.dropConnection('socket-2')).toBe(true)
    desktop.cache.phonesChanged()

    await vi.waitFor(() => expect(desktop.synced).toHaveLength(2))
    expect(desktop.synced[1]!.map((entry) => entry.phoneKey)).toEqual([desktop.phone.deviceId])
  })

  it('reconciles a WSL host on its first ready after a desktop restart', async () => {
    const before = windowsDesktop(true)
    before.clients.add('wsl-ubuntu', before.laptop.deviceId, false, 'socket-1')
    await before.cache.get(wslHost, before.laptop.deviceId)
    before.cache.dispose()

    // Same user data, fresh memory: the roster is empty, the server record survives.
    const after = windowsDesktop(true, before.userData)
    after.wslStatusesChanged()

    await vi.waitFor(() => expect(after.synced).toHaveLength(1))
    const keys = after.synced[0]!.map((entry) => entry.phoneKey)
    expect(keys).toEqual([after.phone.deviceId])
    expect(keys).not.toContain(before.laptop.deviceId)
    expect(after.synced[0]!.some((entry) => entry.scope === 'runtime')).toBe(false)
  })
})
