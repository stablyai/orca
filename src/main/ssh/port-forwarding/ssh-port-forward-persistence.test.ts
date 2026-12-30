import { createServer, type Server } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PortForwardEntry, SavedPortForward } from '#shared/remote-runtime/ssh/ssh-types'
import type { Store } from '../../persistence/loading-store/store'
import type { SshApplicationRequest, SshOperation } from '../application/ssh-application-requests'
import type { SshConnection } from '../connection/ssh-connection'
import type { SshConnectionManager } from '../connection/ssh-connection-manager'
import type { SshConnectionStore } from '../targets/ssh-connection-store'
import { SshPortForwardManager } from './ssh-port-forward'
import type { SshPortForwardProvider } from './ssh-port-forward-provider'
import { setSshTargetRegistryStore } from '../targets/ssh-target-registry'
import {
  setConnectionManager,
  setPersistedStore,
  setPortForwardManager
} from '../application/ssh-application-context'
import { registerSshPortForwardHandlers } from '../../ipc/ssh/ssh-port-forward-handlers'

vi.mock('../application/ssh-renderer-broadcast', () => ({ broadcastPortForwards: vi.fn() }))

const servers: Server[] = []

function listen(host: string, port: number): Promise<Server> {
  return new Promise((resolve, reject) => {
    const server = createServer((socket) => socket.destroy())
    server.once('error', reject)
    server.listen(port, host, () => {
      servers.push(server)
      resolve(server)
    })
  })
}

function close(server: Server): Promise<void> {
  const index = servers.indexOf(server)
  if (index !== -1) {
    servers.splice(index, 1)
  }
  return new Promise((resolve) => server.close(() => resolve()))
}

function boundPort(server: Server): number {
  const address = server.address()
  return typeof address === 'object' && address ? address.port : 0
}

/** Binds 127.0.0.1 like the real SSH providers, with no SSH behind it. */
const loopbackProvider: SshPortForwardProvider = {
  canHandle: () => true,
  async start(startedConn, options) {
    const server = await listen(options.localHost, options.localPort)
    return {
      entry: {
        id: options.id,
        connectionId: options.connectionId,
        localPort: boundPort(server),
        remoteHost: options.remoteHost,
        remotePort: options.remotePort,
        label: options.label
      },
      close: () => close(server),
      dispose: () => void close(server),
      // Like ssh2: the listener belongs to the connection it started on.
      isLive: (current) => current === startedConn
    }
  }
}

afterEach(async () => {
  setPortForwardManager(null)
  setConnectionManager(null)
  setPersistedStore(null)
  setSshTargetRegistryStore(null)
  await Promise.all(servers.splice(0).map((server) => new Promise((r) => server.close(r))))
})

function fakeConnection(): SshConnection {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the manager reads only isDisposed and connection identity.
  return { isDisposed: () => false } as unknown as SshConnection
}

function setupEnsureHarness(provider = loopbackProvider) {
  let activeConn = fakeConnection()
  let savedForwards: SavedPortForward[] = []
  const manager = new SshPortForwardManager({}, [provider])
  setPortForwardManager(manager)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handlers call only getConnection.
  setConnectionManager({ getConnection: () => activeConn } as unknown as SshConnectionManager)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handlers read/update target portForwards only.
  setSshTargetRegistryStore({
    getTarget: () => ({ id: 'target', portForwards: savedForwards }),
    updateTarget: (_id: string, patch: { portForwards?: SavedPortForward[] }) => {
      savedForwards = patch.portForwards ?? []
    }
  } as unknown as SshConnectionStore)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: savedForwardLocalPorts reads only getSshTargets.
  setPersistedStore({
    getSshTargets: () => [{ id: 'target', portForwards: savedForwards }]
  } as unknown as Store)

  const handlers = new Map<SshApplicationRequest, SshOperation>()
  registerSshPortForwardHandlers((channel, operation) => {
    handlers.set(channel, operation)
  })

  return {
    manager,
    getSaved: () => savedForwards,
    reconnect: () => {
      activeConn = fakeConnection()
    },
    add: (args: {
      targetId: string
      localPort: number
      remoteHost: string
      remotePort: number
      label?: string
    }): Promise<PortForwardEntry> =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ssh:addPortForward returns Promise<PortForwardEntry>.
      handlers.get('ssh:addPortForward')!(args) as Promise<PortForwardEntry>,
    update: (args: {
      id: string
      targetId: string
      localPort: number
      remoteHost: string
      remotePort: number
    }) => handlers.get('ssh:updatePortForward')!(args),
    ensure: (args: {
      targetId: string
      remotePort: number
      remoteHost?: string
    }): Promise<{ entry: PortForwardEntry; created: boolean }> =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ssh:ensurePortForward returns Promise<{ entry: PortForwardEntry; created: boolean }>.
      handlers.get('ssh:ensurePortForward')!(args) as Promise<{
        entry: PortForwardEntry
        created: boolean
      }>
  }
}

describe('ssh:ensurePortForward stale replacement and persistence invariants', () => {
  it('closes stale forwards after reconnect, preserves 127/8 targets, and never persists duplicates', async () => {
    const harness = setupEnsureHarness()
    const initial = await harness.add({
      targetId: 'target',
      localPort: 0,
      remoteHost: '127.0.0.2',
      remotePort: 18454,
      label: 'api'
    })

    // Reusing a live 127.0.0.2 forward keeps the same entry without adding a duplicate.
    const reused = await harness.ensure({
      targetId: 'target',
      remoteHost: '127.0.0.2',
      remotePort: 18454
    })
    expect(reused.created).toBe(false)
    expect(reused.entry.id).toBe(initial.id)

    // Reconnect makes the old listener stale; ensure closes it and rebinds the same saved local port.
    harness.reconnect()
    const rebound = await harness.ensure({
      targetId: 'target',
      remoteHost: '127.0.0.2',
      remotePort: 18454
    })
    expect(rebound.created).toBe(true)
    expect(rebound.entry.localPort).toBe(initial.localPort)
    expect(rebound.entry.remoteHost).toBe('127.0.0.2')
    expect(rebound.entry.label).toBe('api')
    expect(harness.manager.listForwards('target')).toHaveLength(1)
    expect(harness.getSaved()).toEqual([
      { localPort: initial.localPort, remoteHost: '127.0.0.2', remotePort: 18454, label: 'api' }
    ])

    // When the saved local port is now occupied by another listener, ensure moves to a free port and drops the old mapping.
    harness.reconnect()
    await harness.manager.closeStaleForwards('target', fakeConnection())
    const blocker = await listen('127.0.0.1', initial.localPort)
    const moved = await harness.ensure({
      targetId: 'target',
      remoteHost: '127.0.0.2',
      remotePort: 18454
    })
    await close(blocker)

    expect(moved.created).toBe(true)
    expect(moved.entry.localPort).not.toBe(initial.localPort)
    expect(harness.manager.listForwards('target')).toHaveLength(1)
    expect(harness.getSaved()).toEqual([
      { localPort: moved.entry.localPort, remoteHost: '127.0.0.2', remotePort: 18454, label: 'api' }
    ])

    // Replacing a stale saved ::1 alias dials canonical 'localhost' so OpenSSH -L never receives bare '::1'.
    const ipv6Saved = await harness.add({
      targetId: 'target',
      localPort: 0,
      remoteHost: '::1',
      remotePort: 18455
    })
    harness.reconnect()
    const normalized = await harness.ensure({
      targetId: 'target',
      remoteHost: 'localhost',
      remotePort: 18455
    })
    expect(normalized.entry.remoteHost).toBe('localhost')
    expect(normalized.entry.localPort).toBe(ipv6Saved.localPort)
    expect(harness.getSaved().filter((forward) => forward.remotePort === 18455)).toEqual([
      { localPort: ipv6Saved.localPort, remoteHost: 'localhost', remotePort: 18455 }
    ])
  })
})

describe('ssh:updatePortForward', () => {
  it('keeps the saved mapping when a disconnect lands while the replaced forward closes', async () => {
    let disconnect: Promise<void> | undefined
    const harness = setupEnsureHarness({
      ...loopbackProvider,
      start: async (conn, options) => {
        const forward = await loopbackProvider.start(conn, options)
        return {
          ...forward,
          close: async () => {
            await forward.close()
            disconnect ??= harness.manager.removeAllForwards('target')
          }
        }
      }
    })
    const { id, localPort } = await harness.add({
      targetId: 'target',
      localPort: 0,
      remoteHost: '127.0.0.1',
      remotePort: 9000
    })

    await expect(
      harness.update({
        id,
        targetId: 'target',
        localPort: 0,
        remoteHost: '127.0.0.1',
        remotePort: 9000
      })
    ).rejects.toThrow('The connection closed while this port forward was starting.')
    await disconnect

    expect(harness.manager.listForwards('target')).toEqual([])
    expect(harness.getSaved()).toEqual([{ localPort, remoteHost: '127.0.0.1', remotePort: 9000 }])
  })
})
