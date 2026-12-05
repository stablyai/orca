// A bot's Tools check and the host MCP list's check hold their servers while a one-shot Unix call
// waits: the socket closing lets go of that call's interest, and only for those checks, not for
// other short calls. Another caller still waiting on the same check keeps it, and gets its answer.
import { mkdtempSync, rmSync } from 'node:fs'
import { createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import '../dispatch/testing/unused-default-rpc-methods.test-fixture'
import { defineMethod } from '../core'
import { OrcaRuntimeService } from '../../orca-runtime'
import { joinHostListHealthCheck } from '../../../mcp-servers/mcp-host-list-health-checks'
import { readRuntimeMetadata } from './runtime-metadata'
import { OrcaRuntimeRpcServer } from './runtime-rpc'

const seen = vi.hoisted(() => {
  const state: {
    signals: Record<string, AbortSignal | undefined>
    /** The host list check's own run: its stop signal, and how to answer it. */
    hostRuns: { signal: AbortSignal; answer: (problems: Record<string, never>) => void }[]
    joined: number
  } = { signals: {}, hostRuns: [], joined: 0 }
  return state
})

const waitsForever =
  (name: string) =>
  (_params: unknown, context: { signal?: AbortSignal }): Promise<Record<string, never>> =>
    new Promise((resolve) => {
      seen.signals[name] = context.signal
      if (!context.signal) {
        // Nothing can stop it: it answers at once, so the server stops cleanly.
        resolve({})
        return
      }
      context.signal.addEventListener('abort', () => resolve({}))
    })

const METHODS = [
  defineMethod({
    name: 'bots.tools.problems',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: waitsForever('bots.tools.problems')
  }),
  defineMethod({
    name: 'mcpServers.problems',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    // The real shared check: each request one client, run once for all who join.
    handler: async (_params, context) => {
      seen.signals['mcpServers.problems'] = context.signal
      seen.joined += 1
      const problems = await joinHostListHealthCheck(
        'codex\0all',
        String(context.requestId),
        context.signal,
        (signal) =>
          new Promise((resolve, reject) => {
            seen.hostRuns.push({ signal, answer: resolve })
            signal.addEventListener('abort', () => reject(new Error('stopped')), { once: true })
          })
      )
      return { problems }
    }
  }),
  defineMethod({
    name: 'test.short',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: waitsForever('test.short')
  })
]

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
  seen.signals = {}
  seen.hostRuns = []
  seen.joined = 0
})

async function startServer(): Promise<{ endpoint: string; authToken: string }> {
  const userDataPath = mkdtempSync(join(tmpdir(), 'orca-tools-check-disconnect-'))
  const server = new OrcaRuntimeRpcServer({
    runtime: new OrcaRuntimeService(),
    userDataPath,
    methods: METHODS
  })
  await server.start()
  cleanups.push(async () => {
    await server.stop().catch(() => {})
    rmSync(userDataPath, { recursive: true, force: true })
  })
  const metadata = readRuntimeMetadata(userDataPath)
  const endpoint = metadata?.transports[0]?.endpoint
  if (!endpoint || !metadata?.authToken) {
    throw new Error('runtime metadata missing')
  }
  return { endpoint, authToken: metadata.authToken }
}

/** Opens a one-shot Unix call of `method`; its answer, or null when the connection closes. */
async function openCall(
  server: { endpoint: string; authToken: string },
  method: string,
  id: string
) {
  const socket = createConnection(server.endpoint)
  socket.on('error', () => {})
  socket.setEncoding('utf8')
  let buffer = ''
  const answer = new Promise<Record<string, unknown> | null>((resolve) => {
    socket.on('data', (chunk: string) => {
      buffer += chunk
      const line = buffer.split('\n').find((frame) => frame.includes('"ok"'))
      if (line) {
        resolve(JSON.parse(line))
      }
    })
    socket.on('close', () => resolve(null))
  })
  await new Promise<void>((resolve) => socket.once('connect', () => resolve()))
  socket.write(`${JSON.stringify({ id, authToken: server.authToken, method })}\n`)
  return { socket, answer }
}

/** Sends `method` over a one-shot Unix connection, then drops the connection once it runs. */
async function sendThenDisconnect(method: string): Promise<AbortSignal | undefined> {
  const call = await openCall(await startServer(), method, 'req-1')
  await vi.waitFor(() => expect(Object.hasOwn(seen.signals, method)).toBe(true))
  call.socket.destroy()
  return seen.signals[method]
}

describe('a bot Tools check over the Unix socket', () => {
  it('lets go of the check promptly when the caller’s connection drops', async () => {
    const signal = await sendThenDisconnect('bots.tools.problems')
    expect(signal).toBeDefined()
    await vi.waitFor(() => expect(signal?.aborted).toBe(true))
  })

  it('leaves another short call’s handler without the connection’s signal, as before', async () => {
    expect(await sendThenDisconnect('test.short')).toBeUndefined()
  })

  it('lets go of the host list’s check when its caller drops, as for a bot’s', async () => {
    const signal = await sendThenDisconnect('mcpServers.problems')
    expect(signal).toBeDefined()
    await vi.waitFor(() => expect(signal?.aborted).toBe(true))
  })
})

describe('the host list’s check shared over Unix calls', () => {
  it('keeps running for a caller still waiting when another drops, and stops when the last does', async () => {
    const server = await startServer()
    const leaving = await openCall(server, 'mcpServers.problems', 'req-leaving')
    const staying = await openCall(server, 'mcpServers.problems', 'req-staying')
    await vi.waitFor(() => expect(seen.joined).toBe(2))
    expect(seen.hostRuns).toHaveLength(1)
    const [run] = seen.hostRuns

    leaving.socket.destroy()
    await expect(leaving.answer).resolves.toBeNull()
    // The other caller still waits on it, so the servers keep running for it.
    expect(run?.signal.aborted).toBe(false)
    run?.answer({})
    await expect(staying.answer).resolves.toMatchObject({ ok: true, result: { problems: {} } })

    // A new check whose only caller drops stops.
    const last = await openCall(server, 'mcpServers.problems', 'req-last')
    await vi.waitFor(() => expect(seen.hostRuns).toHaveLength(2))
    last.socket.destroy()
    await vi.waitFor(() => expect(seen.hostRuns[1]?.signal.aborted).toBe(true))
  })
})
