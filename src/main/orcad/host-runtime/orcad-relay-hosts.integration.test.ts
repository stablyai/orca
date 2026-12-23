// Two real servers: a phone paired only with a headless hub reaches a server the hub saved, through
// the hub, until the hub removes it; the hub's own WSL-host entries are never offered or reached.
import '../../runtime/rpc/dispatch/testing/unused-default-rpc-methods.test-fixture'
import '../../../shared/remote-runtime/host-store/environment-store-worker-test-fixture'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import {
  addEnvironmentFromPairingCode,
  removeEnvironment,
  updateEnvironmentFromPairingCode
} from '../../../shared/remote-runtime/host-store/runtime-environment-store'
import {
  encodePairingOffer,
  parsePairingCode
} from '../../../shared/remote-runtime/pairing/pairing'
import { addWslHostEnvironment } from '../../../shared/remote-runtime/host-store/runtime-environment-wsl-host-store'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { STATUS_METHODS } from '../../runtime/rpc/methods/host-management/status'
import { PAIRING_METHODS } from '../../runtime/rpc/methods/pairing/pairing'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { connectPhone } from '../../runtime/mobile-desktop-relay/mobile-desktop-relay-phone.test-fixture'
import {
  closeRemoteRuntimeRequestConnection,
  getRuntimeEnvironmentStatusSnapshot
} from '../../ipc/runtime-environments/connections/runtime-environment-request-connections'
import {
  MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY,
  RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY
} from '../../../shared/remote-runtime/relay/mobile-desktop-relay-contract'
import { createPairedServerRelayHosts } from '../../ipc/runtime-environments/mobile-relay/paired-server-relay-hosts'
import { createOrcadRelayHosts } from './orcad-relay-hosts'
import { isHostStillSaved } from '../../ipc/runtime-environments/catalog/runtime-environment-saved-host-keys'
import { syncDelegatedPhoneGrants } from '../../runtime/mobile-desktop-relay/delegated-phone-grants'
import { DELEGATED_MOBILE_DEVICE_SYNC_METHOD } from '../../../shared/remote-runtime/pairing/delegated-mobile-device-contract'
import { prepareRecipeVm } from '../../ipc/runtime-environments/managed-orcad/runtime-environment-recipe-vm-wake'
import type * as RecipeVmWake from '../../ipc/runtime-environments/managed-orcad/runtime-environment-recipe-vm-wake'

// The real preparation, observed: a server's first preparation step, before any tunnel or wake.
vi.mock(
  '../../ipc/runtime-environments/managed-orcad/runtime-environment-recipe-vm-wake',
  async (importOriginal) => {
    const actual = await importOriginal<typeof RecipeVmWake>()
    return { ...actual, prepareRecipeVm: vi.fn(actual.prepareRecipeVm) }
  }
)

const hubData = mkdtempSync(join(tmpdir(), 'orcad-relay-hub-'))
setAppEnvironment({
  getPath: () => hubData,
  getAppPath: () => hubData,
  getVersion: () => '0.0.0',
  isPackaged: () => false,
  onWillQuit: () => {},
  exit: () => {},
  getAppMetrics: () => []
})

describe('a headless hub relays its phones to the servers it saved', () => {
  const cleanups: (() => Promise<void> | void)[] = []
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).toReversed()) {
      await cleanup()
    }
  })

  async function startServer(
    userDataPath = mkdtempSync(join(tmpdir(), 'orcad-relay-server-')),
    wsPort = 0
  ) {
    const server = new OrcaRuntimeRpcServer({
      runtime: new OrcaRuntimeService(),
      userDataPath,
      methods: [...STATUS_METHODS, ...PAIRING_METHODS],
      enableWebSocket: true,
      wsPort
    })
    await server.start()
    cleanups.push(() => server.stop())
    return server
  }

  async function startHub(serverData?: string) {
    const server = await startServer(serverData)
    // As in orcad, the hub's own records and its saved-server registry share one user data folder.
    const registry = mkdtempSync(join(tmpdir(), 'orcad-relay-registry-'))
    const hub = await startServer(registry)
    const offer = server.createPairingOffer({ address: '127.0.0.1', name: 'Hub', scope: 'runtime' })
    if (!offer.available) {
      throw new Error('pairing unavailable')
    }
    const saved = await addEnvironmentFromPairingCode(registry, {
      name: 'Build box',
      pairingCode: offer.pairingUrl
    })
    // As on a desktop, a WSL host entry names a distro the hub itself would have to run.
    await addWslHostEnvironment(registry, {
      id: 'wsl:ubuntu',
      name: 'Ubuntu (WSL)',
      pairingCode: encodePairingOffer({
        v: 2,
        endpoint: 'ws://127.0.0.1:41000',
        publicKeyB64: Buffer.alloc(32, 1).toString('base64'),
        deviceToken: 'device-token',
        pairedDeviceId: 'paired-client'
      }),
      record: { kind: 'wsl', distro: 'Ubuntu', localPort: 41000, remotePort: 6768 }
    })
    const relayHosts = createOrcadRelayHosts(registry)
    cleanups.push(relayHosts.stop, () => closeRemoteRuntimeRequestConnection(saved.id))
    hub.setMobileDesktopRelayHosts(relayHosts.hosts)
    cleanups.push(() => hub.setMobileDesktopRelayHosts(null))
    const serverPort = Number(new URL(parsePairingCode(offer.pairingUrl)!.endpoint).port)
    const { publicKeyB64: hostKey } = parsePairingCode(offer.pairingUrl)!
    return { server, serverPort, hostKey, hub, registry, relayHosts, environmentId: saved.id }
  }

  it('answers a phone from the saved server, and stops once the hub removes it', async () => {
    const { server, hub, registry, environmentId } = await startHub()
    const phone = await connectPhone(hub, 'Pixel', cleanups)
    phone.send('hub', 'status.get', {}, null)
    expect(await phone.next('hub')).toMatchObject({
      ok: true,
      result: { capabilities: expect.arrayContaining([MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY]) }
    })
    phone.send('first', 'status.get', {}, `runtime:${environmentId}`)
    expect(await phone.next('first')).toMatchObject({
      ok: true,
      result: { runtimeId: server['runtime'].getRuntimeId() }
    })

    await removeEnvironment(registry, environmentId)
    await vi.waitFor(
      async () => {
        const id = `after-${Math.random()}`
        phone.send(id, 'status.get', {}, `runtime:${environmentId}`)
        expect(await phone.next(id)).toMatchObject({
          ok: false,
          error: { code: 'remote_runtime_unavailable' }
        })
      },
      { timeout: 15_000 }
    )
    // Nor does the hub keep the removed pairing verified and connected.
    await vi.waitFor(() => expect(getRuntimeEnvironmentStatusSnapshot(environmentId)).toBeNull())
  })

  const relayedPhonesOn = (server: OrcaRuntimeRpcServer) =>
    server['deviceRegistry']!.listDevices().filter((device) => device.parentDeviceId)
  const pendingRevocations = (registry: string): unknown[] =>
    JSON.parse(readFileSync(join(registry, 'relayed-phone-revocations.json'), 'utf8'))

  it('drops the phones it relayed to a server once the hub removes that server', async () => {
    const { server, hub, registry, environmentId } = await startHub()
    const phone = await connectPhone(hub, 'Pixel', cleanups)
    phone.send('first', 'status.get', {}, `runtime:${environmentId}`)
    expect(await phone.next('first')).toMatchObject({ ok: true })
    expect(relayedPhonesOn(server)).toHaveLength(1)

    await removeEnvironment(registry, environmentId)
    await vi.waitFor(() => expect(relayedPhonesOn(server)).toEqual([]), { timeout: 15_000 })
    // The removed pairing was kept only until then.
    await vi.waitFor(() => expect(pendingRevocations(registry)).toEqual([]))
  })

  it('drops them once a server that was away when it was removed is back', async () => {
    const serverData = mkdtempSync(join(tmpdir(), 'orcad-relay-server-'))
    const { server, serverPort, hub, registry, environmentId } = await startHub(serverData)
    const phone = await connectPhone(hub, 'Pixel', cleanups)
    phone.send('first', 'status.get', {}, `runtime:${environmentId}`)
    expect(await phone.next('first')).toMatchObject({ ok: true })
    expect(relayedPhonesOn(server)).toHaveLength(1)

    await server.stop()
    await removeEnvironment(registry, environmentId)
    await vi.waitFor(() => expect(pendingRevocations(registry)).toHaveLength(1), {
      timeout: 15_000
    })
    const back = await startServer(serverData, serverPort)
    expect(relayedPhonesOn(back)).toHaveLength(1)
    await vi.waitFor(() => expect(relayedPhonesOn(back)).toEqual([]), { timeout: 30_000 })
    await vi.waitFor(() => expect(pendingRevocations(registry)).toEqual([]))
  })

  it('watches each saved server on its own, so phones see its health and its return', async () => {
    const { server, relayHosts, environmentId } = await startHub()
    await vi.waitFor(
      async () =>
        expect(
          (await relayHosts.hosts.list()).statusByEnvironmentId.get(environmentId)
        ).toMatchObject({ status: { runtimeId: server['runtime'].getRuntimeId() } }),
      { timeout: 15_000 }
    )
  })

  it('cannot rule a host out while a saved record is unreadable', async () => {
    const { hostKey, registry } = await startHub()
    expect(await isHostStillSaved(registry, hostKey)).toBe(true)
    expect(await isHostStillSaved(registry, 'another-host-key')).toBe(false)
    // A record this version can't read may be that host, saved again.
    const file = join(registry, 'orca-environments.json')
    const store = JSON.parse(readFileSync(file, 'utf8'))
    store.environments.push({ id: 'from-a-newer-orca', endpoints: 'unreadable' })
    writeFileSync(file, JSON.stringify(store))
    expect(await isHostStillSaved(registry, hostKey)).toBe(true)
    await expect(isHostStillSaved(registry, 'another-host-key')).rejects.toThrow()
  })

  it('tells its phones when a saved server goes away and when it is back', async () => {
    const serverData = mkdtempSync(join(tmpdir(), 'orcad-relay-server-'))
    const { server, serverPort, relayHosts, environmentId } = await startHub(serverData)
    // The last contact published; a status owner may flap while its first connection settles.
    let inContact: boolean | undefined
    cleanups.push(
      relayHosts.hosts.onStatusChanged((contact) => {
        if (contact?.environmentId === environmentId) {
          inContact = contact.inContact
        }
      })
    )
    const settled = { timeout: 15_000 }
    await vi.waitFor(async () => {
      expect(inContact).toBe(true)
      expect(
        (await relayHosts.hosts.list()).statusByEnvironmentId.get(environmentId)
      ).toMatchObject({ status: { runtimeId: server['runtime'].getRuntimeId() } })
    }, settled)
    await server.stop()
    await vi.waitFor(() => expect(inContact).toBe(false), settled)
    const back = await startServer(serverData, serverPort)
    await vi.waitFor(async () => {
      expect(inContact).toBe(true)
      expect(
        (await relayHosts.hosts.list()).statusByEnvironmentId.get(environmentId)
      ).toMatchObject({ status: { runtimeId: back['runtime'].getRuntimeId() } })
    }, settled)
  })

  it('neither tells a paired desktop/web client it may name a host, nor relays one', async () => {
    const { hub, environmentId } = await startHub()
    const laptop = await connectPhone(hub, 'Laptop', cleanups, { scope: 'runtime' })
    laptop.send('status', 'status.get', {}, null)
    const status = await laptop.next('status')
    expect(status).toMatchObject({ ok: true })
    expect(status).not.toMatchObject({
      result: { capabilities: expect.arrayContaining([RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY]) }
    })
    laptop.send('relayed', 'status.get', {}, `runtime:${environmentId}`)
    expect(await laptop.next('relayed')).toMatchObject({
      ok: false,
      error: { code: 'remote_runtime_unavailable' }
    })
  })

  it('never offers or resolves a WSL host entry', async () => {
    const { relayHosts, environmentId } = await startHub()
    const { hosts } = relayHosts
    expect((await hosts.list()).environments.map((environment) => environment.id)).toEqual([
      environmentId
    ])
    expect(await hosts.resolve('wsl:ubuntu')).toBeNull()
  })

  it('never answers a server removed while it was prepared with another named like its id', async () => {
    const registry = mkdtempSync(join(tmpdir(), 'orcad-relay-registry-'))
    const goneId = 'gone-server-id'
    const namesake = await addEnvironmentFromPairingCode(registry, {
      name: goneId,
      pairingCode: encodePairingOffer({
        v: 2,
        endpoint: 'ws://127.0.0.1:41001',
        publicKeyB64: Buffer.alloc(32, 2).toString('base64'),
        deviceToken: 'namesake-token',
        pairedDeviceId: 'namesake-client'
      })
    })
    // The exact-ID check passed, then the server was removed before preparation read the store.
    const hosts = createPairedServerRelayHosts({
      userDataPath: registry,
      listRelayable: async () => [],
      findRelayable: async () => ({ environment: namesake, reach: null })
    })
    const outcome = await hosts.resolve(goneId).then(
      (host) => host,
      (error: Error) => error.message
    )
    const prepared = vi.mocked(prepareRecipeVm).mock.calls.map(([, environment]) => environment.id)
    expect(prepared).not.toContain(namesake.id)
    expect(outcome).toBe(`Unknown environment: ${goneId}`)
  })

  it('never calls or syncs phones to a server named like a removed one', async () => {
    const namesakeServer = await startServer()
    const offer = namesakeServer.createPairingOffer({
      address: '127.0.0.1',
      name: 'Hub',
      scope: 'runtime'
    })
    if (!offer.available) {
      throw new Error('pairing unavailable')
    }
    const registry = mkdtempSync(join(tmpdir(), 'orcad-relay-registry-'))
    const goneId = 'gone-server-id'
    const namesake = await addEnvironmentFromPairingCode(registry, {
      name: goneId,
      pairingCode: offer.pairingUrl
    })
    cleanups.push(() => closeRemoteRuntimeRequestConnection(namesake.id))
    const hosts = {
      ...createPairedServerRelayHosts({
        userDataPath: registry,
        listRelayable: async () => [],
        findRelayable: async () => undefined
      }),
      hostsBrowserPage: () => false,
      onEnvironmentRetired: () => () => {}
    }
    // The link opened while the server was saved; it was removed before the sync went out.
    const host = {
      environmentId: goneId,
      fence: 'removed',
      pairing: parsePairingCode(offer.pairingUrl)!
    }
    const outcome = await syncDelegatedPhoneGrants(hosts, host, [
      { phoneKey: 'phone-1', name: 'Pixel' }
    ]).then(
      () => 'synced',
      (error: Error) => error.message
    )
    expect(outcome).toBe(`Unknown environment: ${goneId}`)
    const status = await hosts.call(host, 'status.get', undefined).then(
      () => 'answered',
      (error: Error) => error.message
    )
    expect(status).toBe(`Unknown environment: ${goneId}`)
    // Past the status check too: the sync itself never goes to the namesake.
    const sync = await hosts
      .call(host, DELEGATED_MOBILE_DEVICE_SYNC_METHOD, {
        phones: [{ phoneKey: 'phone-1', name: 'Pixel' }]
      })
      .then(
        () => 'answered',
        (error: Error) => error.message
      )
    expect(sync).toBe(`Unknown environment: ${goneId}`)
    expect(
      namesakeServer['deviceRegistry']!.listDevices().filter((device) => device.parentDeviceId)
    ).toEqual([])
  })

  it('never sends a roster to the successor of a server paired again during the sync', async () => {
    const first = await startServer()
    const successor = await startServer()
    const offerFrom = (server: OrcaRuntimeRpcServer) => {
      const offer = server.createPairingOffer({
        address: '127.0.0.1',
        name: 'Hub',
        scope: 'runtime'
      })
      if (!offer.available) {
        throw new Error('pairing unavailable')
      }
      return offer.pairingUrl
    }
    const registry = mkdtempSync(join(tmpdir(), 'orcad-relay-registry-'))
    const saved = await addEnvironmentFromPairingCode(registry, {
      name: 'Build box',
      pairingCode: offerFrom(first)
    })
    cleanups.push(() => closeRemoteRuntimeRequestConnection(saved.id))
    const hosts = {
      ...createPairedServerRelayHosts({
        userDataPath: registry,
        listRelayable: async () => [],
        findRelayable: async (id) =>
          id === saved.id ? { environment: saved, reach: null } : undefined
      }),
      hostsBrowserPage: () => false,
      onEnvironmentRetired: () => () => {}
    }
    const host = (await hosts.resolve(saved.id))!
    const outcome = await syncDelegatedPhoneGrants(
      hosts,
      host,
      [{ phoneKey: 'phone-1', name: 'Pixel' }],
      // The same saved id paired again, to another server, while the sync's bookkeeping ran.
      async () =>
        void (await updateEnvironmentFromPairingCode(registry, saved.id, {
          pairingCode: offerFrom(successor)
        }))
    ).then(
      () => 'synced',
      (error: Error) => error.message
    )
    expect(outcome).not.toBe('synced')
    const children = (server: OrcaRuntimeRpcServer) =>
      server['deviceRegistry']!.listDevices().filter((device) => device.parentDeviceId)
    expect(children(successor)).toEqual([])
    expect(children(first)).toEqual([])
  })
})
