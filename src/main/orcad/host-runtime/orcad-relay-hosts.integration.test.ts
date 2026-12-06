// Two real servers: a phone paired only with a headless hub reaches a server the hub saved, through
// the hub, until the hub removes it; the hub's own WSL-host entries are never offered or reached.
import '../../runtime/rpc/dispatch/testing/unused-default-rpc-methods.test-fixture'
import '../../../shared/remote-runtime/host-store/environment-store-worker-test-fixture'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import {
  addEnvironmentFromPairingCode,
  removeEnvironment
} from '../../../shared/remote-runtime/host-store/runtime-environment-store'
import { encodePairingOffer } from '../../../shared/remote-runtime/pairing/pairing'
import { addWslHostEnvironment } from '../../../shared/remote-runtime/host-store/runtime-environment-wsl-host-store'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { STATUS_METHODS } from '../../runtime/rpc/methods/host-management/status'
import { PAIRING_METHODS } from '../../runtime/rpc/methods/pairing/pairing'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { connectPhone } from '../../runtime/mobile-desktop-relay/mobile-desktop-relay-phone.test-fixture'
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
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).toReversed()) {
      await cleanup()
    }
  })

  async function startServer() {
    const server = new OrcaRuntimeRpcServer({
      runtime: new OrcaRuntimeService(),
      userDataPath: mkdtempSync(join(tmpdir(), 'orcad-relay-server-')),
      methods: [...STATUS_METHODS, ...PAIRING_METHODS],
      enableWebSocket: true,
      wsPort: 0
    })
    await server.start()
    cleanups.push(() => server.stop())
    return server
  }

  async function startHub() {
    const server = await startServer()
    const hub = await startServer()
    const offer = server.createPairingOffer({ address: '127.0.0.1', name: 'Hub', scope: 'runtime' })
    if (!offer.available) {
      throw new Error('pairing unavailable')
    }
    const registry = mkdtempSync(join(tmpdir(), 'orcad-relay-registry-'))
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
    cleanups.push(relayHosts.stop)
    hub.setMobileDesktopRelayHosts(relayHosts.hosts)
    cleanups.push(() => hub.setMobileDesktopRelayHosts(null))
    return { server, hub, registry, hosts: relayHosts.hosts, environmentId: saved.id }
  }

  it('answers a phone from the saved server, and stops once the hub removes it', async () => {
    const { server, hub, registry, environmentId } = await startHub()
    const phone = await connectPhone(hub, 'Pixel', cleanups)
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
  })

  it('never offers or resolves a WSL host entry', async () => {
    const { hosts, environmentId } = await startHub()
    expect((await hosts.list()).environments.map((environment) => environment.id)).toEqual([
      environmentId
    ])
    expect(await hosts.resolve('wsl:ubuntu')).toBeNull()
  })
})
