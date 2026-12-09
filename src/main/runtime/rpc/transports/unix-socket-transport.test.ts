import { createConnection, type Socket } from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { UnixSocketTransport } from './unix-socket-transport'

const cleanups: (() => void)[] = []
afterEach(() => {
  while (cleanups.length) {
    cleanups.pop()!()
  }
})

type CollectedClient = {
  socket: Socket
  frames: Record<string, unknown>[]
}

function openClient(endpoint: string, request: Record<string, unknown>): CollectedClient {
  const frames: Record<string, unknown>[] = []
  const socket = createConnection(endpoint)
  let buffer = ''
  socket.on('error', () => {})
  socket.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8')
    let newline = buffer.indexOf('\n')
    while (newline !== -1) {
      const raw = buffer.slice(0, newline).trim()
      buffer = buffer.slice(newline + 1)
      if (raw) {
        const frame: Record<string, unknown> = JSON.parse(raw)
        frames.push(frame)
      }
      newline = buffer.indexOf('\n')
    }
  })
  socket.on('connect', () => {
    socket.write(`${JSON.stringify(request)}\n`)
  })
  cleanups.push(() => socket.destroy())
  return { socket, frames }
}

async function startVoidHandlerTransport(
  handler: (
    msg: string,
    reply: (response: string) => void,
    context?: { startKeepalive: () => void }
  ) => void
): Promise<{ endpoint: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'orca-unix-transport-'))
  cleanups.push(() => rmSync(dir, { force: true, recursive: true }))
  const endpoint = join(dir, 's.sock')
  const transport = new UnixSocketTransport({ endpoint, kind: 'unix', keepaliveIntervalMs: 40 })
  transport.onMessage(handler)
  await transport.start()
  cleanups.push(() => transport.stop())
  return { endpoint }
}

function keepaliveSeen(client: CollectedClient): boolean {
  return client.frames.some((frame) => frame._keepalive === true)
}

// A void handler must keep the original one-shot unary semantics: the first reply completes the
// dispatch and clears its keepalive timer. A leaked inflight entry would keep emitting keepalive
// frames to an already-replied client forever.
describe('UnixSocketTransport void message handlers', () => {
  it('completes a synchronous void handler on its first reply and clears its keepalive', async () => {
    const { endpoint } = await startVoidHandlerTransport((_msg, reply, context) => {
      context?.startKeepalive()
      reply(JSON.stringify({ id: 'req_1', ok: true, result: { echoed: true } }))
    })

    const client = openClient(endpoint, { id: 'req_1', method: 'test.echo' })
    await vi.waitFor(() => expect(client.frames.length).toBeGreaterThanOrEqual(1))
    expect(client.frames[0]).toMatchObject({ id: 'req_1', ok: true, result: { echoed: true } })

    // The cleanup microtask clears the keepalive timer before its first 40ms tick; a leak would
    // keep emitting frames, which the bounded wait catches.
    await expect(
      vi.waitFor(() => expect(keepaliveSeen(client)).toBe(true), { timeout: 100 })
    ).rejects.toThrow()
  })

  it('completes an asynchronous void handler on its callback reply and clears its keepalive', async () => {
    const { endpoint } = await startVoidHandlerTransport((_msg, reply, context) => {
      context?.startKeepalive()
      setTimeout(() => {
        reply(JSON.stringify({ id: 'req_2', ok: true, result: { echoed: true } }))
      }, 20)
    })

    const client = openClient(endpoint, { id: 'req_2', method: 'test.echo' })
    await vi.waitFor(() => expect(client.frames.length).toBeGreaterThanOrEqual(1))
    expect(client.frames[0]).toMatchObject({ id: 'req_2', ok: true, result: { echoed: true } })

    await expect(
      vi.waitFor(() => expect(keepaliveSeen(client)).toBe(true), { timeout: 100 })
    ).rejects.toThrow()
  })

  it('still serves a second request on the same socket after a void handler replied', async () => {
    let requests = 0
    const { endpoint } = await startVoidHandlerTransport((_msg, reply) => {
      requests += 1
      reply(JSON.stringify({ id: 'req_3', ok: true, result: { count: requests } }))
    })

    const client = openClient(endpoint, { id: 'req_3', method: 'test.echo' })
    await vi.waitFor(() => expect(client.frames.length).toBeGreaterThanOrEqual(1))
    expect(client.frames[0]).toMatchObject({ result: { count: 1 } })

    client.socket.write(`${JSON.stringify({ id: 'req_3', method: 'test.echo' })}\n`)
    await vi.waitFor(() => expect(client.frames.length).toBeGreaterThanOrEqual(2))
    expect(client.frames[1]).toMatchObject({ result: { count: 2 } })
  })
})
