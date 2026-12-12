import { createServer } from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'

const storage = new Map<string, string>()
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async (key: string) => storage.get(key) ?? null,
    setItem: async (key: string, value: string) => void storage.set(key, value)
  }
}))

import {
  getAppEnvironment,
  hasAppEnvironment,
  setAppEnvironment
} from '@orca/test-host/shared/app-lifecycle/app-environment'
import { parsePairingCode } from '@orca/test-host/shared/remote-runtime/pairing/pairing'
import { OrcaRuntimeService } from '@orca/test-host/main/runtime/orca-runtime'
import { OrcaRuntimeRpcServer } from '@orca/test-host/main/runtime/rpc/server/runtime-rpc'
import { STATUS_METHODS } from '@orca/test-host/main/runtime/rpc/methods/host-management/status'
import { RUNTIME_CLIENT_CAPABILITY_METHODS } from '@orca/test-host/main/runtime/rpc/methods/client-events/runtime-client-capabilities'
import { createStableLogicalRpcClient } from '@orca/test-mobile/transport/connection/stable-logical-rpc-client'
import { connect } from '@orca/test-mobile/transport/rpc/direct-rpc-connect'
import { MobileHostRoutes } from '@orca/test-mobile/transport/connection/mobile-host-routes'
import {
  toStoredHostProfile,
  writeStoredHostProfiles,
  loadStoredHostProfiles
} from '@orca/test-mobile/host-catalog/host-metadata-store'
import type { HostProfile } from '@orca/test-mobile/host-catalog/host-profile'
import { MobileDirectDial } from '@orca/test-mobile/transport/connection/mobile-direct-dial'

// Server startup, several encrypted socket handshakes and shutdown can exceed 5s on a busy worker.
it('authenticates the next direct address without Relay, then returns to priority on a drop', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-route-phone-'))
  const previousEnvironment = hasAppEnvironment() ? getAppEnvironment() : null
  setAppEnvironment({
    getPath: (name) => (name === 'userData' ? root : join(root, name)),
    getAppPath: () => root,
    getVersion: () => '0.0.0-test',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  })
  const server = new OrcaRuntimeRpcServer({
    runtime: new OrcaRuntimeService(),
    userDataPath: root,
    enableWebSocket: true,
    pinnedBindHost: '127.0.0.1',
    wsPort: 0,
    methods: [...STATUS_METHODS, ...RUNTIME_CLIENT_CAPABILITY_METHODS]
  })
  const offline = createServer((socket) => socket.destroy())
  const WebSocket = globalThis.WebSocket
  let release: (() => void) | undefined
  try {
    await server.start()
    await new Promise<void>((resolve) => offline.listen(0, '127.0.0.1', resolve))
    const address = offline.address()
    const offer = server.createPairingOffer({ address: '127.0.0.1', scope: 'mobile' })
    if (!offer.available || !address || typeof address === 'string') {
      throw new Error('missing test endpoint')
    }
    const pairing = parsePairingCode(offer.pairingUrl)!
    const lan = 'ws://192.168.44.2:6768'
    const vpn = 'ws://100.88.45.1:6768'
    let localNetwork = false
    let both = false
    const closed = `ws://127.0.0.1:${address.port}`
    const sockets: WebSocket[] = []
    // Only the network map is synthetic. Both links use real local WebSockets and the host's E2EE.
    globalThis.WebSocket = class extends WebSocket {
      constructor(url: string | URL) {
        super(both || (String(url) === lan) === localNetwork ? pairing.endpoint : closed)
        sockets.push(this)
      }
    }
    const host: HostProfile = {
      id: 'node',
      name: 'Server',
      lastConnected: 1,
      deviceToken: pairing.deviceToken,
      publicKeyB64: pairing.publicKeyB64,
      endpoint: lan,
      routePreferences: {
        version: 1,
        revision: 1,
        pinnedId: null,
        orderEdited: true,
        hiddenKeys: [],
        routes: [
          { id: 'paired', source: 'paired' },
          { id: 'r1-0', url: vpn, source: 'learned' }
        ]
      }
    }
    await writeStoredHostProfiles([toStoredHostProfile(host)])
    const open = (endpoint: string, routes: MobileDirectDial) =>
      connect(endpoint, host.deviceToken, host.publicKeyB64, { routes })
    const manager = new MobileHostRoutes(host, open)
    expect(manager.reachesOffLan(false)).toBe(false)
    const logical = createStableLogicalRpcClient(
      open(lan, new MobileDirectDial(manager.controller)),
      'lan'
    )
    release = () => {
      manager.stop()
      logical.close()
    }
    manager.bind(logical)
    let connected = Promise.withResolvers<void>()
    logical.onStateChange((state) => {
      if (state === 'connected') {
        manager.onConnected()
        connected.resolve()
      } else if (state === 'reconnecting') {
        manager.controller.disconnected()
      }
    })
    await connected.promise
    expect(logical.getState()).toBe('connected')
    expect(logical.getActivePath?.()).toBe('tailscale')
    expect(logical.getDirectEndpoint?.()).toBe(vpn)
    expect(manager.reachesOffLan(false)).toBe(true)
    // This host has no discovery RPC. The saved routes and live session must survive.
    const routes = logical.directRoutes!
    expect(await routes.run({ kind: 'refreshRoutes' })).toMatchObject({
      ok: false,
      problem: 'unsupported'
    })
    expect(routes.read()).toMatchObject({ activeId: 'r1-0', revision: 1 })
    expect(await logical.sendRequest('status.get', {})).toMatchObject({ ok: true })
    localNetwork = true
    connected = Promise.withResolvers<void>()
    sockets.at(-1)?.close()
    await connected.promise
    expect(logical.getDirectEndpoint?.()).toBe(lan)
    expect(logical.getState()).toBe('connected')
    expect(logical.getActivePath?.()).toBe('lan')
    expect(manager.reachesOffLan(true)).toBe(true)
    expect(await logical.sendRequest('status.get', {})).toMatchObject({ ok: true })
    expect(await routes.run({ kind: 'connectVia', id: 'r1-0' })).toMatchObject({ ok: false })
    expect(logical.getDirectEndpoint?.()).toBe(lan)
    both = true
    expect(await routes.run({ kind: 'testRoute', id: 'r1-0' })).toMatchObject({ ok: true })
    expect(logical.getDirectEndpoint?.()).toBe(lan)
    expect(await routes.run({ kind: 'connectVia', id: 'r1-0' })).toMatchObject({
      ok: true,
      snapshot: { activeId: 'r1-0', temporary: true }
    })
    expect(logical.getDirectEndpoint?.()).toBe(vpn)
    expect(
      await routes.run({
        kind: 'mutateRoutes',
        revision: 1,
        edit: { kind: 'reorder', ids: ['r1-0', 'paired'] }
      })
    ).toMatchObject({ ok: true })
    expect(
      await routes.run({ kind: 'mutateRoutes', revision: 2, edit: { kind: 'pin', id: 'paired' } })
    ).toMatchObject({ ok: true })
    const saved = (await loadStoredHostProfiles())?.[0]
    expect(saved?.routePreferences).toMatchObject({
      revision: 3,
      pinnedId: 'paired',
      routes: [{ id: 'r1-0' }, { id: 'paired' }]
    })
    expect(JSON.stringify(saved)).not.toContain(host.deviceToken)
    expect(logical.getDirectEndpoint?.()).toBe(lan)
    expect(manager.reachesOffLan(true)).toBe(false)
  } finally {
    release?.()
    globalThis.WebSocket = WebSocket
    offline.close()
    await server.stop()
    if (previousEnvironment) {
      setAppEnvironment(previousEnvironment)
    }
    rmSync(root, { recursive: true, force: true })
  }
}, 30_000)
