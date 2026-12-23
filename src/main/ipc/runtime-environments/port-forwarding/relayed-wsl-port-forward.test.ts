// A paired machine's own WSL host forwards its ports through that machine's relay, naming the host,
// so the forward reaches the guest's loopback; its forwards live and die with the machine.
import { connect, createServer, type Server } from 'node:net'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY } from '../../../../shared/remote-runtime/relay/mobile-desktop-relay-contract'
import { NETWORK_PORT_FORWARD_RUNTIME_CAPABILITY } from '../../../../shared/remote-runtime/protocol/workspace-ports-runtime-capabilities'
import { BROWSER_NETWORK_TUNNEL_WINDOW_V2_CAPABILITY } from '../../../../shared/browser/runtime/browser-runtime-capabilities'
import { useVouchingSocketOwnerHelper } from '../../../browser/network/tunnels/darwin-socket-owner-helper.test-fixture'
import { runtimeHostKeyFingerprint } from '../catalog/runtime-environment-host-key'

// `legacy`: a host that attaches without connection windows, bounding nothing this side sends.
type Answer = 'ready' | 'legacy' | 'stopped'
const state = vi.hoisted(() => {
  const relayed: { method: string; options: Record<string, unknown> }[] = []
  const ownSocketDials: string[] = []
  const answers: Answer[] = []
  const retired: ((environmentId: string) => void)[] = []
  const published: ((snapshot: unknown) => void)[] = []
  // While set, the host answers no attach until it settles.
  const gate: { held: Promise<void> | null } = { held: null }
  return {
    gate,
    saved: new Map<string, unknown>(),
    published,
    handlers: new Map<string, (event: unknown, input: unknown) => unknown>(),
    snapshots: new Map<string, unknown>(),
    disconnected: new Set<string>(),
    relayed,
    ownSocketDials,
    answers,
    retired
  }
})

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (event: unknown, input: unknown) => unknown) =>
      state.handlers.set(channel, handler)
  },
  BrowserWindow: { getAllWindows: () => [] }
}))
vi.mock('../connections/runtime-environment-request-connections', () => ({
  getRuntimeEnvironmentStatusSnapshot: (id: string) => state.snapshots.get(id) ?? null
}))
vi.mock('../connectivity/runtime-environment-manual-disconnect', () => ({
  isRuntimeEnvironmentManuallyDisconnected: (id: string) => state.disconnected.has(id),
  runtimeEnvironmentManualDisconnectReason: () => 'disconnected',
  clearRuntimeEnvironmentManualDisconnect: () => {}
}))
vi.mock('../connections/runtime-environment-transport-generation', () => ({
  onRuntimeEnvironmentTransportGenerationRetired: (listener: (id: string) => void) =>
    state.retired.push(listener)
}))
vi.mock('../status/runtime-environment-status-owner', () => ({
  onRuntimeEnvironmentStatusPublished: (listener: (snapshot: unknown) => void) =>
    state.published.push(listener)
}))
vi.mock('../managed-orcad/runtime-environment-managed-tunnel', () => ({
  resolveManagedRuntimeEnvironment: async (_path: string, id: string) => {
    throw new Error(`Unknown environment: ${id}`)
  }
}))
// The store knows this machine and the servers paired with it, never a relayed WSL host.
vi.mock('../../../../shared/remote-runtime/host-store/runtime-environment-store', () => ({
  resolveEnvironment: async (_path: string, id: string) => {
    if (id !== 'windows') {
      throw new Error(`Unknown environment: ${id}`)
    }
    return { id, name: 'Windows', runtimeId: 'windows-runtime' }
  }
}))
vi.mock('../../../../shared/remote-runtime/host-catalog/runtime-environments', async (actual) => ({
  ...(await actual<object>()),
  getPreferredPairedRuntimeConnection: () => ({
    endpoint: 'ws://127.0.0.1:9',
    hostPublicKeyB64: 'windows-key',
    credential: { kind: 'token', deviceToken: 'device-token' }
  })
}))
// A forward on its own socket would land on the machine itself, never on its WSL host.
vi.mock('../../../../shared/remote-runtime/requests/remote-runtime-subscription-transport', () => ({
  subscribeRemoteRuntimeTransport: async (_connection: unknown, method: string) => {
    state.ownSocketDials.push(method)
    throw new Error('dialed the machine itself')
  }
}))
vi.mock('../relayed-wsl/relayed-wsl-host-connection', () => ({
  closeRelayedWslHostConnection: () => {},
  relayedWslHostConnection: () => ({
    subscribe: async (
      method: string,
      _params: unknown,
      _timeoutMs: number,
      callbacks: { onResponse: (response: unknown) => void },
      _signal: unknown,
      options: Record<string, unknown>
    ) => {
      state.relayed.push({ method, options })
      const answer = state.answers.shift() ?? 'ready'
      const capabilities = answer === 'ready' ? [BROWSER_NETWORK_TUNNEL_WINDOW_V2_CAPABILITY] : []
      const held = state.gate.held ?? Promise.resolve()
      // Answered on a later turn, as a socket's reply is, after the attach returned.
      void held
        .then(() => new Promise(setImmediate))
        .then(() =>
          callbacks.onResponse(
            answer !== 'stopped'
              ? {
                  id: 'r',
                  ok: true,
                  result: { type: 'ready', tunnelGeneration: 1, capabilities },
                  _meta: {}
                }
              : {
                  id: 'r',
                  ok: false,
                  error: { code: 'remote_runtime_unavailable', message: 'stopped' },
                  _meta: {}
                }
          )
        )
      return { requestId: 'r', close: () => {}, sendBinary: () => true }
    }
  })
}))

const { registerRuntimeEnvironmentPortForwardHandlers, forgetPortForwardsOfRemovedEnvironments } =
  await import('./runtime-environment-port-forward-handlers')
const { closeAllPairedPortForwards, listPairedPortForwards } =
  await import('../../../ports/paired-forwards/paired-port-forwards')
const { retireRemovedRuntimeEnvironment } =
  await import('../catalog/runtime-environment-removal-cleanup')

const HOST = 'relayed-wsl:windows:wsl%3AUbuntu'

async function freePort(): Promise<number> {
  const server: Server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  await new Promise<void>((resolve) => server.close(() => resolve()))
  if (!address || typeof address === 'string') {
    throw new Error('no port')
  }
  return address.port
}

const ensure = (remotePort: number): Promise<unknown> =>
  Promise.resolve(
    state.handlers.get('runtimeEnvironments:ensurePortForward')!(
      {},
      { environmentId: HOST, remotePort, verify: true }
    )
  )

const retire = (environmentId: string): void => state.retired.forEach((fn) => fn(environmentId))

describe('a relayed WSL host’s port forwards', () => {
  let restoreOwnerHelper = async (): Promise<void> => {}
  beforeAll(async () => {
    restoreOwnerHelper = (await useVouchingSocketOwnerHelper()).restore
  })
  afterAll(() => restoreOwnerHelper())

  beforeEach(() => {
    state.snapshots.set('windows', {
      verification: 'verified',
      status: { capabilities: [RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY] }
    })
    state.disconnected.clear()
    state.relayed.length = 0
    state.ownSocketDials.length = 0
    state.answers.length = 0
    state.saved.clear()
    state.gate.held = null
    registerRuntimeEnvironmentPortForwardHandlers({
      getUserDataPath: () => '/tmp/orca-test',
      store: {
        getPairedPortForwards: () => Object.fromEntries(state.saved),
        setPairedPortForwards: (id, record) =>
          record ? state.saved.set(id, record) : state.saved.delete(id)
      }
    })
  })
  afterEach(() => closeAllPairedPortForwards())

  it('dial the WSL host through its machine’s relay, naming the host, on the person’s Forward', async () => {
    const remotePort = await freePort()

    await ensure(remotePort)

    expect(state.ownSocketDials).toEqual([])
    expect(state.relayed).toHaveLength(1)
    const [dial] = state.relayed
    expect(dial.method).toBe('network.portForward')
    expect(dial.options).toMatchObject({
      executionHost: 'runtime:wsl%3AUbuntu',
      idlePassive: false
    })
    expect(dial.options.channelCapabilities).toContain(NETWORK_PORT_FORWARD_RUNTIME_CAPABILITY)
    expect(listPairedPortForwards(HOST).map((entry) => entry.remotePort)).toEqual([remotePort])
  })

  it('never dial the machine at all when it can’t relay to its WSL host', async () => {
    state.snapshots.set('windows', { verification: 'verified', status: { capabilities: [] } })

    await expect(ensure(await freePort())).rejects.toThrow(/needs an Orca update/)
    expect(state.relayed).toEqual([])
    expect(state.ownSocketDials).toEqual([])
    expect(listPairedPortForwards(HOST)).toEqual([])
  })

  it('redial passively after the machine’s transport is replaced, so a stopped host is not woken', async () => {
    const remotePort = await freePort()
    await ensure(remotePort)
    const [entry] = listPairedPortForwards(HOST)

    retire('windows')
    state.answers.push('stopped')
    const socket = connect(entry.localPort, '127.0.0.1')
    socket.on('error', () => {})
    await vi.waitFor(() => expect(state.relayed).toHaveLength(2))
    socket.destroy()

    expect(state.relayed[1].options).toMatchObject({
      executionHost: 'runtime:wsl%3AUbuntu',
      idlePassive: true
    })
    expect(state.ownSocketDials).toEqual([])
  })

  it('stop when a person disconnects the machine, and survive a registry read that knows it', async () => {
    await ensure(await freePort())

    await forgetPortForwardsOfRemovedEnvironments(new Set(['windows']))
    expect(listPairedPortForwards(HOST)).toHaveLength(1)

    state.disconnected.add('windows')
    retire('windows')
    await vi.waitFor(() => expect(listPairedPortForwards(HOST)).toEqual([]))
  })

  it('refuse a host without connection windows, which would queue unbounded bytes on the shared socket', async () => {
    state.answers.push('legacy')

    await expect(ensure(await freePort())).rejects.toThrow(/needs an Orca update to forward/)
    expect(listPairedPortForwards(HOST)).toEqual([])
  })

  it('listen again on their saved ports once the machine is back, dialing nothing', async () => {
    const localPort = await freePort()
    state.saved.set(HOST, {
      hostKeyFingerprint: runtimeHostKeyFingerprint('windows-key'),
      forwards: [{ localPort, remoteHost: 'localhost', remotePort: 3000, source: 'manual' }]
    })

    state.published.forEach((listener) =>
      listener({
        environmentId: 'windows',
        verification: 'verified',
        status: { capabilities: [RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY] }
      })
    )

    await vi.waitFor(() =>
      expect(listPairedPortForwards(HOST).map((entry) => entry.localPort)).toEqual([localPort])
    )
    expect(state.relayed).toEqual([])
  })

  it('are forgotten when the machine is removed', async () => {
    await ensure(await freePort())
    expect(state.saved.has(HOST)).toBe(true)

    await retireRemovedRuntimeEnvironment('windows', () => {}, {
      getRemoteLayoutSnapshotWorkspace: () => undefined,
      setRemoteLayoutSnapshotWorkspace: () => {},
      setRemoteLayoutSnapshot: () => {},
      setHostRepoCatalogSnapshot: () => {},
      removeWorkspaceSessionHost: () => {}
    })

    await vi.waitFor(() => expect(listPairedPortForwards(HOST)).toEqual([]))
    expect(state.saved.has(HOST)).toBe(false)
  })

  it('dial again, waking, when a Forward lands on a passive redial its host refuses', async () => {
    const remotePort = await freePort()
    await ensure(remotePort)
    const [entry] = listPairedPortForwards(HOST)
    retire('windows')
    let release = (): void => {}
    state.gate.held = new Promise<void>((resolve) => (release = resolve))
    state.answers.push('stopped', 'ready')

    // A page polling the forwarded port redials passively; the host, stopped idle, refuses it.
    const socket = connect(entry.localPort, '127.0.0.1')
    socket.on('error', () => {})
    await vi.waitFor(() => expect(state.relayed).toHaveLength(2))
    const forward = ensure(remotePort)
    await new Promise((resolve) => setImmediate(resolve))
    state.gate.held = null
    release()

    await forward
    socket.destroy()
    expect(state.relayed.slice(1).map((dial) => dial.options.idlePassive)).toEqual([true, false])
  })

  it('answer that a relayed host shares no loopback here, even with its machine offline', async () => {
    state.snapshots.set('windows', { verification: 'unreachable' })

    await expect(
      state.handlers.get('runtimeEnvironments:wslHostSharesLoopback')!({}, { environmentId: HOST })
    ).resolves.toBe(false)
  })
})
