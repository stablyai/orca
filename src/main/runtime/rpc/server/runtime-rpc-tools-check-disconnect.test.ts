// A bot's Tools check holds its servers while a one-shot Unix call waits: the socket closing lets go
// of that call's interest, and only for the check, not for other short calls.
import { mkdtempSync, rmSync } from 'node:fs'
import { createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import '../dispatch/testing/unused-default-rpc-methods.test-fixture'
import { defineMethod } from '../core'
import { OrcaRuntimeService } from '../../orca-runtime'
import { readRuntimeMetadata } from './runtime-metadata'
import { OrcaRuntimeRpcServer } from './runtime-rpc'

const seen = vi.hoisted(() => {
  const state: { signals: Record<string, AbortSignal | undefined> } = { signals: {} }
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
    params: null,
    handler: waitsForever('bots.tools.problems')
  }),
  defineMethod({
    name: 'test.short',
    permission: 'workspace',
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

/** Sends `method` over a one-shot Unix connection, then drops the connection once it runs. */
async function sendThenDisconnect(method: string): Promise<AbortSignal | undefined> {
  const { endpoint, authToken } = await startServer()
  const socket = createConnection(endpoint)
  socket.on('error', () => {})
  await new Promise<void>((resolve) => socket.once('connect', () => resolve()))
  socket.write(`${JSON.stringify({ id: 'req-1', authToken, method })}\n`)
  await vi.waitFor(() => expect(Object.hasOwn(seen.signals, method)).toBe(true))
  socket.destroy()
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
})
