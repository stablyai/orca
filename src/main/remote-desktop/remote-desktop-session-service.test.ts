import { connect, createServer, type Server, type Socket } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RemoteDesktopError } from '../../shared/remote-desktop/remote-desktop-contract'
import {
  RemoteDesktopSessionService,
  type RemoteDesktopForwards
} from './remote-desktop-session-service'
import type { RemoteDesktopRuntimeEvent } from './remote-desktop-runtime-connection'

type FakeConnection = { isDisposed: () => boolean }

function fakeForwards(
  localPort = 0
): RemoteDesktopForwards<FakeConnection> & { removed: string[] } {
  const removed: string[] = []
  return {
    removed,
    addForward: async () => ({ id: 'pf-1', localPort }),
    removeForwardAndWait: async (id) => {
      removed.push(id)
    },
    removeAllForwards: async () => undefined,
    closeAll: async () => undefined
  }
}

type Recorded = { data: Buffer[]; closed: (RemoteDesktopError | undefined)[] }

function recordingSink(): Recorded & {
  sink: { data: (bytes: Uint8Array) => void; closed: (error?: RemoteDesktopError) => void }
} {
  const recorded: Recorded = { data: [], closed: [] }
  return {
    ...recorded,
    sink: {
      data: (bytes) => recorded.data.push(Buffer.from(bytes)),
      closed: (error) => recorded.closed.push(error)
    }
  }
}

function until(check: () => boolean): Promise<void> {
  return vi.waitFor(() => {
    if (!check()) {
      throw new Error('not yet')
    }
  })
}

const servers: Server[] = []

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))))
})

async function vncServer(): Promise<{ port: number; peers: Socket[]; received: Buffer[] }> {
  const peers: Socket[] = []
  const received: Buffer[] = []
  const server = createServer((socket) => {
    peers.push(socket)
    socket.on('data', (bytes) => received.push(bytes))
    socket.write('RFB 003.889\n')
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  return { port: typeof address === 'object' && address ? address.port : 0, peers, received }
}

function directService(port: number): RemoteDesktopSessionService<FakeConnection> {
  return new RemoteDesktopSessionService({
    resolveRoute: () => ({ ok: true, route: { kind: 'direct', host: '127.0.0.1' } }),
    getSshConnection: () => undefined,
    loadCredential: async () => ({ username: 'admin', password: 'pw' }),
    forwards: fakeForwards(),
    connect: (host) => connect({ host, port })
  })
}

describe('RemoteDesktopSessionService', () => {
  it('relays bytes both ways and reports a server hang-up', async () => {
    const server = await vncServer()
    const service = directService(server.port)
    const recorded = recordingSink()

    const result = await service.open('runtime:env-1', recorded.sink)
    expect(result.ok).toBe(true)
    const sessionId = result.ok ? result.sessionId : ''
    await until(() => Buffer.concat(recorded.data).toString() === 'RFB 003.889\n')

    service.write(sessionId, new TextEncoder().encode('RFB 003.008\n'))
    await until(() => Buffer.concat(server.received).toString() === 'RFB 003.008\n')
    expect(await service.credentialFor(sessionId)).toEqual({ username: 'admin', password: 'pw' })

    server.peers[0].destroy()
    await until(() => recorded.closed.length === 1)
    expect(recorded.closed[0]?.code).toBe('session_lost')
    expect(await service.credentialFor(sessionId)).toBeNull()
  })

  it('closes quietly when the window ends the session', async () => {
    const server = await vncServer()
    const service = directService(server.port)
    const recorded = recordingSink()
    const result = await service.open('runtime:env-1', recorded.sink)
    const sessionId = result.ok ? result.sessionId : ''

    await service.close(sessionId)
    await service.close(sessionId)

    expect(recorded.closed).toEqual([undefined])
  })

  it('reports an unreachable screen sharing service and drops its tunnel', async () => {
    const closedServer = await vncServer()
    const port = closedServer.port
    await new Promise((done) => servers.pop()!.close(done))
    const forwards = fakeForwards(port)
    const service = new RemoteDesktopSessionService({
      resolveRoute: () => ({ ok: true, route: { kind: 'ssh', targetId: 'box' } }),
      getSshConnection: () => ({ isDisposed: () => false }),
      loadCredential: async () => null,
      forwards
    })

    const result = await service.open('ssh:box', recordingSink().sink)

    expect(result.ok ? null : result.error.code).toBe('vnc_unreachable')
    expect(forwards.removed).toEqual(['pf-1'])
  })

  it('asks for an SSH connection before tunneling', async () => {
    const service = new RemoteDesktopSessionService<FakeConnection>({
      resolveRoute: () => ({ ok: true, route: { kind: 'ssh', targetId: 'box' } }),
      getSshConnection: () => undefined,
      loadCredential: async () => null,
      forwards: fakeForwards()
    })

    const result = await service.open('ssh:box', recordingSink().sink)

    expect(result.ok ? null : result.error.code).toBe('ssh_not_connected')
  })

  describe('paired Topo hosts', () => {
    function runtimeService(opts: { failRpc?: boolean } = {}) {
      let emit: (event: RemoteDesktopRuntimeEvent) => void = () => undefined
      const writes: { subscriptionId: string; data: string }[] = []
      const close = vi.fn()
      const openRuntimeStream = vi.fn(
        async (_environmentId: string, onEvent: (event: RemoteDesktopRuntimeEvent) => void) => {
          emit = onEvent
          if (opts.failRpc) {
            queueMicrotask(() => onEvent({ type: 'error', message: 'Method not found' }))
          }
          return {
            write: async (subscriptionId: string, data: string) => {
              writes.push({ subscriptionId, data })
            },
            close
          }
        }
      )
      const resolveRoute = vi.fn(() => ({
        ok: false as const,
        error: { code: 'host_not_private' as const, message: 'public address' }
      }))
      const service = new RemoteDesktopSessionService({
        resolveRoute,
        getSshConnection: () => undefined,
        loadCredential: async () => ({ username: 'saved', password: 'saved' }),
        forwards: fakeForwards(),
        openRuntimeStream
      })
      return {
        service,
        emit: (e: RemoteDesktopRuntimeEvent) => emit(e),
        writes,
        close,
        resolveRoute
      }
    }

    it('streams the host’s agent over the runtime channel with its one-time password', async () => {
      const { service, emit, writes, close } = runtimeService()
      const recorded = recordingSink()
      const opening = service.open('runtime:env-1', recorded.sink)
      await until(() => true)
      emit({ type: 'ready', subscriptionId: 'sub-9', credential: { password: 'Agent123' } })
      emit({ type: 'data', data: Buffer.from('RFB 003.008\n').toString('base64') })
      const result = await opening
      if (!result.ok) {
        throw new Error(result.error.message)
      }
      await until(() => recorded.data.length === 1)
      expect(String(recorded.data[0])).toBe('RFB 003.008\n')
      expect(await service.credentialFor(result.sessionId)).toEqual({
        username: null,
        password: 'Agent123'
      })

      service.write(result.sessionId, Buffer.from('hi'))
      service.write(result.sessionId, Buffer.from('yo'))
      await until(() => writes.length === 2)
      expect(writes.map((w) => Buffer.from(w.data, 'base64').toString())).toEqual(['hi', 'yo'])
      expect(writes[0].subscriptionId).toBe('sub-9')

      emit({ type: 'closed', error: { code: 'session_lost', message: 'gone' } })
      await until(() => recorded.closed.length === 1)
      expect(close).toHaveBeenCalled()
    })

    it('falls back to the direct route, and reports the runtime failure if that fails too', async () => {
      const { service, resolveRoute } = runtimeService({ failRpc: true })
      const result = await service.open('runtime:env-1', recordingSink().sink)
      expect(resolveRoute).toHaveBeenCalled()
      expect(result.ok ? null : result.error).toEqual({
        code: 'session_lost',
        message: 'Method not found'
      })
    })
  })
})
