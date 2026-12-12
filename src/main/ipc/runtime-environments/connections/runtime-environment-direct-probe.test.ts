import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { removeTempDirs } from '../../../../shared/testing/remove-temp-dirs.test-support'
import { parsePairingCode } from '../../../../shared/remote-runtime/pairing/pairing'
import { pairedRuntimeConnectionFromOffer } from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { RemoteRuntimeSharedControlConnection } from '../../../../shared/remote-runtime/control/remote-runtime-shared-control-connection'
import { DirectRouteController } from '../../../../shared/remote-runtime/routes/direct-route-controller'
import { routePreferences } from '../../../../shared/remote-runtime/routes/route-preferences'
import { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { OrcaRuntimeRpcServer } from '../../../runtime/rpc/server/runtime-rpc'
import { STATUS_METHODS } from '../../../runtime/rpc/methods/host-management/status'
import { PAIRING_METHODS } from '../../../runtime/rpc/methods/pairing/pairing'
import { discoverDesktopRoutes, probeDesktopRoute } from './runtime-environment-direct-probe'
import { IndependentDesktopRoutes } from './runtime-environment-independent-routes'

it('skips an address taken by a different Orca, then opens the control channel with the original identity', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-route-trust-'))
  const hosts = ['other', 'paired'].map(
    (name) =>
      new OrcaRuntimeRpcServer({
        runtime: new OrcaRuntimeService(),
        userDataPath: mkdtempSync(join(root, name)),
        enableWebSocket: true,
        pinnedBindHost: '127.0.0.1',
        wsPort: 0,
        methods: name === 'other' ? [...STATUS_METHODS] : [...STATUS_METHODS, ...PAIRING_METHODS]
      })
  )
  let control: RemoteRuntimeSharedControlConnection | undefined
  try {
    for (const server of hosts) {
      await server.start()
    }
    const offer = hosts[1]!.createPairingOffer({
      address: '127.0.0.1',
      scope: 'runtime',
      reach: 'network'
    })
    if (!offer.available) {
      throw new Error('Missing pairing')
    }
    const paired = pairedRuntimeConnectionFromOffer(parsePairingCode(offer.pairingUrl)!)
    const wrong = hosts[0]!.getWebSocketEndpoint()!
    const routes = new DirectRouteController(
      wrong,
      {
        ...routePreferences(wrong),
        routes: [
          { id: 'paired', source: 'paired' },
          { id: 'r1-0', url: paired.endpoint, source: 'manual' }
        ]
      },
      {
        probe: (endpoint, timeout, signal) => probeDesktopRoute(paired, endpoint, timeout, signal),
        discover: async () => [],
        save: async () => {},
        changed: () => {}
      }
    )
    const independent = new IndependentDesktopRoutes()
    const observe = () =>
      independent.connect(paired, routes, {
        signal: new AbortController().signal,
        deadline: performance.now() + 5000,
        open: async (endpoint) => endpoint
      })
    const observed = await observe()
    expect(observed).toBe(paired.endpoint)
    expect(routes.activeId).toBeNull()
    routes.connected('paired')
    expect(await observe()).toBe(paired.endpoint)
    expect(routes.activeId).toBe('paired')
    const status = await routes.select(true)
    expect(status.ok).toBe(true)
    expect(routes.activeId).toBe('r1-0')
    const connection = {
      ...paired,
      endpoint: wrong,
      directRoute: {
        endpoint: () => routes.endpoint(),
        prepare: async () => {},
        connected: () => {},
        disconnected: () => {}
      }
    }
    // A loopback-pinned listener deliberately advertises no interfaces. The read itself must work.
    expect(await discoverDesktopRoutes(connection, new AbortController().signal)).toEqual([])
    control = new RemoteRuntimeSharedControlConnection(connection)
    expect(await control.request('status.get', undefined, 5000)).toMatchObject({ ok: true })
    expect(await control.request('pairing.listDevices', {}, 5000)).toMatchObject({
      ok: false,
      error: { code: 'forbidden' }
    })
    await expect(routes.connectVia('paired')).rejects.toMatchObject({ problem: 'trust' })
    expect(routes.activeId).toBe('r1-0')
    expect(await control.request('status.get', undefined, 5000)).toMatchObject({ ok: true })

    // A host predating discovery can still verify a manually saved address.
    const older = hosts[0]!.createPairingOffer({
      address: '127.0.0.1',
      scope: 'runtime',
      reach: 'network'
    })
    if (!older.available) {
      throw new Error('Missing legacy pairing')
    }
    const legacy = pairedRuntimeConnectionFromOffer(parsePairingCode(older.pairingUrl)!)
    const signal = new AbortController().signal
    await expect(discoverDesktopRoutes(legacy, signal)).rejects.toMatchObject({
      problem: 'unsupported'
    })
    expect((await probeDesktopRoute(legacy, wrong, 5000, signal)).value.ok).toBe(true)
  } finally {
    control?.close()
    await Promise.all(hosts.map((server) => server.stop()))
    await removeTempDirs([root])
  }
})
