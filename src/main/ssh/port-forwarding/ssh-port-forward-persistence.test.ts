import { connect, createServer, type Server, type Socket } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PortForwardEntry, SavedPortForward } from '#shared/remote-runtime/ssh/ssh-types'
import type { Store } from '../../persistence/loading-store/store'
import type { SshApplicationRequest, SshOperation } from '../application/ssh-application-requests'
import { SshConnection } from '../connection/ssh-connection'
import type { SshConnectionManager } from '../connection/ssh-connection-manager'
import type { SshConnectionStore } from '../targets/ssh-connection-store'
import { SshPortForwardManager } from './ssh-port-forward'
import type { SshPortForwardProvider } from './ssh-port-forward-provider'
import { restorePortForwards } from './ssh-port-forward-persistence'
import { forgetForwardFailures, listUnrestoredPortForwards } from './ssh-port-forward-unrestored'
import { Ssh2PortForwardProvider } from './ssh2-port-forward-provider'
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

function setupEnsureHarness(provider = loopbackProvider, conn = fakeConnection()) {
  let activeConn = conn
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

describe('a local server on every address of a forward port', () => {
  // Linux refuses the overlapping bind by itself; only macOS and Windows need Orca's own check.
  it('keeps its port through restore, add and edit, and gives it back when it stops', async () => {
    const harness = setupEnsureHarness()
    const mapping = { targetId: 'target', remoteHost: '127.0.0.1', remotePort: 5432 }
    const { localPort } = await harness.add({ ...mapping, localPort: 0 })
    const saved = harness.getSaved()
    await harness.manager.removeAllForwards('target')
    const localServer = await listen('0.0.0.0', localPort)

    await restorePortForwards('target')
    expect(harness.manager.listForwards('target')).toEqual([])
    expect(listUnrestoredPortForwards('target')).toEqual([
      { ...saved[0], error: expect.stringContaining('EADDRINUSE') }
    ])
    await expect(harness.add({ ...mapping, localPort })).rejects.toThrow('EADDRINUSE')
    expect(harness.getSaved()).toEqual(saved)

    const other = await harness.add({ ...mapping, localPort: 0, remotePort: 5433 })
    await expect(harness.update({ ...mapping, id: other.id, localPort })).rejects.toThrow(
      'EADDRINUSE'
    )
    expect(harness.manager.listForwards('target')).toEqual([other])

    await close(localServer)
    forgetForwardFailures('target')
    await restorePortForwards('target')
    expect(harness.manager.listForwards('target').map((forward) => forward.localPort)).toEqual([
      other.localPort,
      localPort
    ])
  })
})

/** Like `handle_request()`: answers only the first connection, then stops listening. */
function listenOneShotRemote(): Promise<{
  port: number
  firstRequest: Promise<string>
  destroy: () => void
}> {
  let first: Socket | undefined
  let resolveFirst: (request: string) => void = () => {}
  const firstRequest = new Promise<string>((resolve) => {
    resolveFirst = resolve
  })
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    if (first) {
      socket.destroy()
      return
    }
    first = socket
    server.close()
    let request = ''
    socket.on('error', () => socket.destroy())
    socket.on('data', (chunk: Buffer) => {
      request += chunk.toString()
      if (request.endsWith('\r\n\r\n')) {
        socket.end('HTTP/1.0 200 OK\r\n\r\nok')
      }
    })
    // A half-open server never closes on its own; the client's FIN marks the end of its request.
    socket.on('end', () => {
      resolveFirst(request)
      socket.end()
    })
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () =>
      resolve({
        port: boundPort(server),
        firstRequest,
        destroy: () => {
          first?.destroy()
          server.close()
        }
      })
    )
  })
}

describe('ssh:ensurePortForward over ssh2', () => {
  it('does not consume a one-shot remote listener while ensuring an ssh2 forward', async () => {
    const remote = await listenOneShotRemote()
    // Every direct-tcpip channel dials the one-shot server, whatever the requested destination.
    const client = {
      forwardOut: (
        _srcHost: string,
        _srcPort: number,
        _dstHost: string,
        _dstPort: number,
        callback: (err: Error | undefined, channel?: Socket) => void
      ) => {
        const channel = connect(remote.port, '127.0.0.1')
        const onError = (err: Error): void => callback(err)
        channel.once('error', onError)
        channel.once('connect', () => {
          channel.removeListener('error', onError)
          callback(undefined, Object.assign(channel, { close: () => channel.destroy() }))
        })
      }
    }
    const conn: SshConnection = Object.assign(Object.create(SshConnection.prototype), {
      isDisposed: () => false,
      getClient: () => client
    })
    const harness = setupEnsureHarness(new Ssh2PortForwardProvider(), conn)
    let entryId: string | undefined
    let browser: Socket | undefined
    try {
      const { entry } = await harness.ensure({
        targetId: 'target',
        remoteHost: 'localhost',
        remotePort: 18456
      })
      entryId = entry.id
      const socket = connect(entry.localPort, '127.0.0.1')
      browser = socket
      const response = await new Promise<string>((resolve, reject) => {
        let received = ''
        socket.on('data', (chunk: Buffer) => {
          received += chunk.toString()
        })
        socket.on('error', reject)
        socket.on('close', () => resolve(received))
        socket.end('GET / HTTP/1.0\r\n\r\n')
      })

      expect(await remote.firstRequest).toBe('GET / HTTP/1.0\r\n\r\n')
      expect(response).toBe('HTTP/1.0 200 OK\r\n\r\nok')
    } finally {
      browser?.destroy()
      remote.destroy()
      if (entryId) {
        await harness.manager.removeForwardAndWait(entryId)
      }
    }
  })
})
