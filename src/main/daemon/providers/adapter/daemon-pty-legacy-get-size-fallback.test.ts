import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createServer, type Server, type Socket } from 'node:net'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createNdjsonParser,
  encodeNdjson
} from '../../../../shared/json-stream/main-process-ndjson-framer'
import {
  ensureDaemonSocketDir,
  shortDaemonSocketDir
} from '../../endpoint/publication/daemon-socket-endpoint-path'
import { getDaemonSocketPath } from '../../launch/daemon-spawner'
import { DaemonProtocolError } from '../../protocol/daemon-errors'
import type { DaemonEndpointIdentity } from '../../protocol/daemon-hello-protocol'
import {
  GET_SIZE_PROTOCOL_VERSION,
  STABLE_PANE_ATTACH_ONLY_DAEMON_PROTOCOL_VERSION
} from '../../protocol/daemon-protocol-version'
import { NOTIFY_PREFIX } from '../../protocol/daemon-rpc-contract'
import type { SessionInfo } from '../../protocol/daemon-session-info'
import { DaemonPtyAdapter } from './daemon-pty-adapter'

type RecordedRequest = { type: string; payload: unknown }
type RpcReply = { ok: true; payload: unknown } | { ok: false; error: string } | 'drop'
type VersionedEndpoint = { requests: RecordedRequest[]; close(): Promise<void> }

function makeSession(overrides: Partial<SessionInfo> & { sessionId: string }): SessionInfo {
  return {
    state: 'running',
    shellState: 'ready',
    isAlive: true,
    pid: 4242,
    cwd: '/tmp',
    cols: 80,
    rows: 24,
    createdAt: 1_700_000_000_000,
    ...overrides
  }
}

const attachReply = (pid: number): RpcReply => ({
  ok: true,
  payload: { isNew: false, snapshot: null, pid, shellState: 'ready' }
})

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

const makeIdentity = (n: number): DaemonEndpointIdentity => ({
  pid: 1000 * n + n,
  startedAtMs: 1_700_000_000_000 + n,
  launchNonce: `inc-${n}`
})

async function startVersionedEndpoint(opts: {
  socketPath: string
  protocolVersion: number
  daemonIdentity?: DaemonEndpointIdentity
  handleRequest: (type: string, payload: unknown) => RpcReply
}): Promise<VersionedEndpoint> {
  if (process.platform !== 'win32') {
    ensureDaemonSocketDir(opts.socketPath)
    rmSync(opts.socketPath, { force: true })
  }
  const requests: RecordedRequest[] = []
  const sockets = new Set<Socket>()
  const server: Server = createServer((socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))

    let greeted = false
    const parser = createNdjsonParser(
      (raw) => {
        if (!isRecord(raw)) {
          return
        }
        if (!greeted) {
          greeted = true
          expect(raw.type).toBe('hello')
          expect(raw.version).toBe(opts.protocolVersion)
          socket.write(
            encodeNdjson({
              type: 'hello',
              ok: true,
              ...(opts.daemonIdentity ? { daemonIdentity: opts.daemonIdentity } : {})
            })
          )
          return
        }
        if (
          typeof raw.id !== 'string' ||
          typeof raw.type !== 'string' ||
          raw.id.startsWith(NOTIFY_PREFIX)
        ) {
          return
        }
        requests.push({ type: raw.type, payload: raw.payload })
        const reply = opts.handleRequest(raw.type, raw.payload)
        if (reply === 'drop') {
          socket.destroy()
          return
        }
        socket.write(encodeNdjson({ id: raw.id, ...reply }))
      },
      () => {}
    )
    socket.on('data', (chunk) => parser.feed(chunk.toString('utf8')))
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(opts.socketPath, () => {
      server.off('error', reject)
      resolve()
    })
  })

  return {
    requests,
    async close() {
      for (const socket of sockets) {
        socket.destroy()
      }
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }
}

describe('DaemonPtyAdapter legacy getSize compatibility', () => {
  let dir: string
  let socketPath: string
  let tokenPath: string
  let endpoint: VersionedEndpoint | null = null
  let adapter: DaemonPtyAdapter | null = null

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'daemon-pty-legacy-size-'))
    socketPath = getDaemonSocketPath(dir)
    tokenPath = join(dir, 'daemon.token')
    writeFileSync(tokenPath, 'test-token\n')
  })

  afterEach(async () => {
    adapter?.dispose()
    adapter = null
    if (endpoint) {
      await endpoint.close()
      endpoint = null
    }
    const uid = process.getuid?.()
    if (process.platform !== 'win32' && uid !== undefined) {
      rmSync(shortDaemonSocketDir(dir, uid), { recursive: true, force: true })
    }
    rmSync(dir, { recursive: true, force: true })
  })

  it('uses listSessions on pre-getSize daemons for liveness and attach geometry', async () => {
    const sessions = [
      makeSession({ sessionId: 'live', cols: 132, rows: 43, isAlive: true }),
      makeSession({ sessionId: 'exited', state: 'exited', isAlive: false }),
      makeSession({ sessionId: 'corrupt', cols: 0, rows: 24, isAlive: true })
    ]
    endpoint = await startVersionedEndpoint({
      socketPath,
      protocolVersion: GET_SIZE_PROTOCOL_VERSION - 1,
      handleRequest: (type) =>
        type === 'listSessions'
          ? { ok: true, payload: { sessions } }
          : type === 'createOrAttach'
            ? attachReply(4242)
            : { ok: false, error: `Unknown request type: ${type}` }
    })
    adapter = new DaemonPtyAdapter({
      socketPath,
      tokenPath,
      protocolVersion: GET_SIZE_PROTOCOL_VERSION - 1
    })

    const attached = await adapter.attach('live')
    expect(attached).toMatchObject({ id: 'live', pid: 4242 })
    expect(endpoint.requests.map((r) => r.type)).toEqual(['listSessions', 'createOrAttach'])
    expect(endpoint.requests[1]?.payload).toMatchObject({ sessionId: 'live', cols: 132, rows: 43 })

    await expect(adapter.probePtyLiveness('live')).resolves.toBe(true)
    await expect(adapter.probePtyLiveness('exited')).resolves.toBe(false)
    await expect(adapter.probePtyLiveness('missing')).resolves.toBe(false)
    await expect(adapter.attach('corrupt')).rejects.toBeInstanceOf(DaemonProtocolError)
    expect(endpoint.requests.filter((r) => r.type === 'getSize')).toEqual([])
  })

  it('falls back on unsupported getSize, caches per connection, and resets on reconnect', async () => {
    const protocolVersion = STABLE_PANE_ATTACH_ONLY_DAEMON_PROTOCOL_VERSION
    const sessions = [
      makeSession({ sessionId: 'live', cols: 140, rows: 48, isAlive: true }),
      makeSession({ sessionId: 'exited', state: 'exited', isAlive: false })
    ]
    const handleUnsupported = (type: string): RpcReply =>
      type === 'listSessions'
        ? { ok: true, payload: { sessions } }
        : type === 'createOrAttach'
          ? attachReply(4242)
          : { ok: false, error: `Unknown request type: ${type}` }

    endpoint = await startVersionedEndpoint({
      socketPath,
      protocolVersion,
      daemonIdentity: makeIdentity(1),
      handleRequest: handleUnsupported
    })
    adapter = new DaemonPtyAdapter({ socketPath, tokenPath, protocolVersion })
    await adapter.establishLifecycleLease()

    await expect(adapter.probePtyLiveness('live')).resolves.toBe(true)
    expect(endpoint.requests.map((r) => r.type)).toEqual(['getSize', 'listSessions'])

    endpoint.requests.length = 0
    await expect(adapter.probePtyLiveness('exited')).resolves.toBe(false)
    await expect(adapter.probePtyLiveness('missing')).resolves.toBe(false)
    await expect(adapter.getAppliedSize('live')).resolves.toEqual({ cols: 140, rows: 48 })
    await expect(adapter.attach('live')).resolves.toMatchObject({ id: 'live', pid: 4242 })
    expect(endpoint.requests.filter((r) => r.type === 'getSize')).toEqual([])
    expect(endpoint.requests.find((r) => r.type === 'createOrAttach')?.payload).toMatchObject({
      sessionId: 'live',
      cols: 140,
      rows: 48,
      attachOnly: true
    })

    const closeAndWaitDisconnect = async () => {
      await endpoint!.close()
      await vi.waitFor(() => expect(adapter!.getDaemonIdentity()).toBeNull())
    }

    await closeAndWaitDisconnect()
    // Incarnation 2 still rejects getSize; attach-first proves reconnect resets the cache.
    endpoint = await startVersionedEndpoint({
      socketPath,
      protocolVersion,
      daemonIdentity: makeIdentity(2),
      handleRequest: handleUnsupported
    })
    await expect(adapter.attach('live')).resolves.toMatchObject({ id: 'live', pid: 4242 })
    expect(endpoint.requests.map((r) => r.type)).toEqual([
      'getSize',
      'listSessions',
      'createOrAttach'
    ])
    expect(endpoint.requests[2]?.payload).toMatchObject({
      sessionId: 'live',
      cols: 140,
      rows: 48,
      attachOnly: true
    })

    await closeAndWaitDisconnect()
    // Incarnation 3 supports getSize; reconnect re-enables direct getSize without listSessions.
    endpoint = await startVersionedEndpoint({
      socketPath,
      protocolVersion,
      daemonIdentity: makeIdentity(3),
      handleRequest: (type, payload) => {
        if (type === 'getSize') {
          const id = isRecord(payload) ? payload.sessionId : undefined
          return { ok: true, payload: { size: id === 'live' ? { cols: 160, rows: 50 } : null } }
        }
        return type === 'createOrAttach'
          ? attachReply(5252)
          : { ok: false, error: `Unexpected request type: ${type}` }
      }
    })
    await expect(adapter.attach('live')).resolves.toMatchObject({ id: 'live', pid: 5252 })
    expect(endpoint.requests.map((r) => r.type)).toEqual(['getSize', 'createOrAttach'])
    expect(endpoint.requests[1]?.payload).toMatchObject({
      sessionId: 'live',
      cols: 160,
      rows: 50,
      attachOnly: true
    })
    await expect(adapter.probePtyLiveness('live')).resolves.toBe(true)
    await expect(adapter.probePtyLiveness('missing')).resolves.toBe(false)
    expect(endpoint.requests.filter((r) => r.type === 'listSessions')).toEqual([])
  })

  it('keeps ordinary getSize transport failure unavailable without fallback or caching', async () => {
    const protocolVersion = STABLE_PANE_ATTACH_ONLY_DAEMON_PROTOCOL_VERSION
    let mode: 'rpc-error' | 'ok' | 'drop' = 'rpc-error'
    endpoint = await startVersionedEndpoint({
      socketPath,
      protocolVersion,
      daemonIdentity: makeIdentity(4),
      handleRequest: (type) =>
        type !== 'getSize'
          ? { ok: false, error: `Unexpected request type: ${type}` }
          : mode === 'rpc-error'
            ? { ok: false, error: 'daemon busy' }
            : mode === 'drop'
              ? 'drop'
              : { ok: true, payload: { size: { cols: 120, rows: 36 } } }
    })
    adapter = new DaemonPtyAdapter({ socketPath, tokenPath, protocolVersion })
    await adapter.establishLifecycleLease()

    await expect(adapter.probePtyLiveness('live')).resolves.toBeNull()
    await expect(adapter.attach('live')).rejects.toThrow('daemon busy')
    expect(endpoint.requests.filter((r) => r.type === 'listSessions')).toEqual([])

    mode = 'ok'
    await expect(adapter.probePtyLiveness('live')).resolves.toBe(true)
    expect(endpoint.requests.filter((r) => r.type === 'listSessions')).toEqual([])

    mode = 'drop'
    await expect(adapter.probePtyLiveness('live')).resolves.toBeNull()
    expect(endpoint.requests.filter((r) => r.type === 'listSessions')).toEqual([])
  })
})
