// Two real servers: a phone paired only with a headless hub reaches servers the hub saved, through
// the hub, until the hub removes them; the hub's own WSL-host entries are never offered or reached.
import '../../runtime/rpc/dispatch/testing/unused-default-rpc-methods.test-fixture'
import '../../../shared/remote-runtime/host-store/environment-store-worker-test-fixture'
import { mkdtempSync } from 'node:fs'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import {
  addEnvironmentFromPairingCode,
  removeEnvironment
} from '../../../shared/remote-runtime/host-store/runtime-environment-store'
import { encodePairingOffer } from '../../../shared/remote-runtime/pairing/pairing'
import { getEnvironmentStorePath } from '../../../shared/remote-runtime/host-store/runtime-environment-store-records'
import { addWslHostEnvironment } from '../../../shared/remote-runtime/host-store/runtime-environment-wsl-host-store'
import { removeTempDirs } from '../../../shared/testing/remove-temp-dirs.test-support'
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
  const tempDirs: string[] = [hubData]

  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).toReversed()) {
      await cleanup()
    }
  })

  afterAll(async () => {
    await removeTempDirs(tempDirs.splice(0))
  })

  function makeTempDir(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix))
    tempDirs.push(dir)
    return dir
  }

  function nextReply(phone: Awaited<ReturnType<typeof connectPhone>>, id: string) {
    return vi.waitFor(
      () => {
        const frame = phone.frames.find((candidate) => candidate.id === id)
        expect(frame).toBeDefined()
        return frame!
      },
      { timeout: 10_000 }
    )
  }

  async function startServer(userDataPath = makeTempDir('orcad-relay-server-'), wsPort = 0) {
    const server = new OrcaRuntimeRpcServer({
      runtime: new OrcaRuntimeService(),
      userDataPath,
      methods: [...STATUS_METHODS, ...PAIRING_METHODS],
      enableWebSocket: true,
      wsPort
    })
    await server.start()
    cleanups.push(() => server.stop())
    return { server, userDataPath }
  }

  async function startHub() {
    const { server } = await startServer()
    const { server: hub, userDataPath: hubUserDataPath } = await startServer()
    const offer = server.createPairingOffer({ address: '127.0.0.1', name: 'Hub', scope: 'runtime' })
    if (!offer.available) {
      throw new Error('pairing unavailable')
    }
    const registry = makeTempDir('orcad-relay-registry-')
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
    return { server, hub, hubUserDataPath, registry, relayHosts, environmentId: saved.id }
  }

  it('answers a phone from the saved server, persists delegated sync, and stops once removed', async () => {
    const { server, hub, hubUserDataPath, registry, environmentId } = await startHub()
    const phone = await connectPhone(hub, 'Pixel', cleanups)
    phone.send('hub-status', 'status.get', {}, null)
    expect(await nextReply(phone, 'hub-status')).toMatchObject({
      ok: true,
      result: { capabilities: expect.arrayContaining([MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY]) }
    })

    phone.send('first', 'status.get', {}, `runtime:${environmentId}`)
    expect(await nextReply(phone, 'first')).toMatchObject({
      ok: true,
      result: { runtimeId: server['runtime'].getRuntimeId() }
    })

    const recordedServers: unknown = JSON.parse(
      await readFile(join(hubUserDataPath, 'relayed-phone-servers.json'), 'utf8')
    )
    expect(recordedServers).toEqual([environmentId])

    await removeEnvironment(registry, environmentId)
    await vi.waitFor(
      async () => {
        const id = `after-${Math.random()}`
        phone.send(id, 'status.get', {}, `runtime:${environmentId}`)
        expect(await nextReply(phone, id)).toMatchObject({
          ok: false,
          error: { code: 'remote_runtime_unavailable' }
        })
      },
      { timeout: 15_000 }
    )
    // Nor does the hub keep the removed pairing verified and connected.
    await vi.waitFor(() => expect(getRuntimeEnvironmentStatusSnapshot(environmentId)).toBeNull())
  })

  it('watches each saved server on its own, so phones see its health and newly added servers', async () => {
    const { server, hub, registry, relayHosts, environmentId } = await startHub()
    await vi.waitFor(
      async () =>
        expect(
          (await relayHosts.hosts.list()).statusByEnvironmentId.get(environmentId)
        ).toMatchObject({ status: { runtimeId: server['runtime'].getRuntimeId() } }),
      { timeout: 15_000 }
    )

    // A server added after startup is discovered and probed without restarting orcad.
    const { server: secondServer } = await startServer()
    const secondOffer = secondServer.createPairingOffer({
      address: '127.0.0.1',
      name: 'Hub',
      scope: 'runtime'
    })
    if (!secondOffer.available) {
      throw new Error('pairing unavailable')
    }
    const added = await addEnvironmentFromPairingCode(registry, {
      name: 'GPU box',
      pairingCode: secondOffer.pairingUrl
    })
    cleanups.push(() => closeRemoteRuntimeRequestConnection(added.id))

    await vi.waitFor(
      async () =>
        expect((await relayHosts.hosts.list()).statusByEnvironmentId.get(added.id)).toMatchObject({
          status: { runtimeId: secondServer['runtime'].getRuntimeId() }
        }),
      { timeout: 15_000 }
    )

    const phone = await connectPhone(hub, 'Pixel', cleanups)
    phone.send('second', 'status.get', {}, `runtime:${added.id}`)
    expect(await nextReply(phone, 'second')).toMatchObject({
      ok: true,
      result: { runtimeId: secondServer['runtime'].getRuntimeId() }
    })
  })

  it('neither tells a paired desktop/web client it may name a host, nor relays one', async () => {
    const { hub, environmentId } = await startHub()
    const laptop = await connectPhone(hub, 'Laptop', cleanups, { scope: 'runtime' })
    laptop.send('status', 'status.get', {}, null)
    const status = await nextReply(laptop, 'status')
    expect(status).toMatchObject({ ok: true })
    expect(status).not.toMatchObject({
      result: { capabilities: expect.arrayContaining([RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY]) }
    })
    laptop.send('relayed', 'status.get', {}, `runtime:${environmentId}`)
    expect(await nextReply(laptop, 'relayed')).toMatchObject({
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
    const registry = makeTempDir('orcad-relay-registry-')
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
    expect(await hosts.resolve(goneId)).toBeNull()
    expect(await hosts.call({ environmentId: goneId }, 'status.get', undefined)).toMatchObject({
      ok: false,
      error: { code: 'remote_runtime_unavailable' }
    })
    expect(
      await hosts.call({ environmentId: goneId }, 'pairing.delegatedMobileDevice.sync', {
        phones: []
      })
    ).toMatchObject({
      ok: false,
      error: { code: 'remote_runtime_unavailable' }
    })
  })

  it('preserves unreadable saved server IDs and rejects when the store file is missing or corrupt', async () => {
    const registry = makeTempDir('orcad-relay-registry-')
    const storePath = getEnvironmentStorePath(registry)
    const hosts = createPairedServerRelayHosts({
      userDataPath: registry,
      listRelayable: async () => [],
      findRelayable: async () => undefined
    })
    // Missing store file cannot prove deletion: configuredIds rejects so startup cleanup preserves reminders.
    await expect(hosts.configuredIds?.()).rejects.toThrow()

    await writeFile(
      storePath,
      JSON.stringify({
        version: 1,
        environments: [{ id: 'future-format-server', unsupportedField: true }]
      }),
      'utf8'
    )
    expect(await hosts.configuredIds?.()).toEqual(['future-format-server'])

    // Corrupt registry cannot prove absence: configuredIds rejects rather than returning empty.
    await writeFile(storePath, '{not-valid-json', 'utf8')
    await expect(hosts.configuredIds?.()).rejects.toThrow()

    // Explicit empty registry file proves all servers were removed.
    await writeFile(storePath, JSON.stringify({ version: 1, environments: [] }), 'utf8')
    expect(await hosts.configuredIds?.()).toEqual([])
    await rm(storePath)
    await expect(hosts.configuredIds?.()).rejects.toThrow()
  })
})
