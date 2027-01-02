import { createConnection, type Socket } from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { HELD_STREAM_CAP, UnixSocketTransport } from './unix-socket-transport'

let cleanup: (() => Promise<void>) | null = null
afterEach(async () => {
  await cleanup?.()
  cleanup = null
})

async function startTransport(
  onAbort: () => void,
  replies = ['{"frame":1}', '{"frame":2}']
): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), 'orca-cli-stream-'))
  const endpoint =
    process.platform === 'win32'
      ? `\\\\.\\pipe\\orca-cli-stream-${process.pid}-${Date.now()}`
      : join(dir, 's.sock')
  const transport = new UnixSocketTransport({
    endpoint,
    kind: process.platform === 'win32' ? 'named-pipe' : 'unix'
  })
  transport.onMessage(async (_msg, reply, context) => {
    context?.signal.addEventListener('abort', onAbort)
    for (const line of replies) {
      reply(line)
    }
  })
  await transport.start()
  cleanup = async () => {
    await transport.stop()
    rmSync(dir, { recursive: true, force: true })
  }
  return endpoint
}

it('streams a CLI subscription and aborts it only when its socket closes', async () => {
  let aborted = false
  const endpoint = await startTransport(() => {
    aborted = true
  })
  const socket = createConnection(endpoint)
  const lines: string[] = []
  await new Promise<void>((resolve) => {
    socket.setEncoding('utf8')
    socket.on('data', (chunk: string) => {
      lines.push(...chunk.split('\n').filter(Boolean))
      if (lines.length === 2) {
        resolve()
      }
    })
    socket.write(`${JSON.stringify({ id: 'a', method: 'agentSession.subscribe', stream: true })}\n`)
  })
  expect(lines).toEqual(['{"frame":1}', '{"frame":2}'])
  expect(aborted).toBe(false)
  socket.destroy()
  await vi.waitFor(() => expect(aborted).toBe(true))
})

it('refuses a stream over the cap, still serves short calls, and frees a slot on close', async () => {
  const endpoint = await startTransport(() => {}, ['{"frame":1}'])
  const open = (message: object) =>
    new Promise<{ socket: Socket; line: string }>((resolve, reject) => {
      const socket = createConnection(endpoint)
      socket.setEncoding('utf8')
      socket.once('error', reject)
      socket.once('data', (chunk: string) => resolve({ socket, line: chunk.trim() }))
      socket.write(`${JSON.stringify(message)}\n`)
    })
  const stream = { id: 'a', method: 'terminal.subscribe', stream: true }
  const held = await Promise.all(Array.from({ length: HELD_STREAM_CAP }, () => open(stream)))
  const over = await open(stream)
  expect(JSON.parse(over.line)).toMatchObject({
    id: 'a',
    ok: false,
    error: { code: 'runtime_busy' }
  })
  const short = await open({ id: 'b', method: 'status.get' })
  expect(short.line).toBe('{"frame":1}')
  held[0].socket.destroy()
  await vi.waitFor(async () => {
    const next = await open(stream)
    held.push(next)
    expect(next.line).toBe('{"frame":1}')
  })
  for (const { socket } of [...held, over, short]) {
    socket.destroy()
  }
})

it.each([
  '{"id":"a","ok":false,"error":{"code":"forbidden","message":"no"}}',
  '{"id":"a","ok":true,"result":{"type":"end"},"_meta":{},"streaming":true}'
])(
  'releases a refused or ended CLI subscription without waiting for its socket to close',
  async (last) => {
    let aborted = false
    const endpoint = await startTransport(() => {
      aborted = true
    }, [last])
    const socket = createConnection(endpoint)
    socket.write(`${JSON.stringify({ id: 'a', method: 'terminal.subscribe', stream: true })}\n`)
    await vi.waitFor(() => expect(aborted).toBe(true))
    socket.destroy()
  }
)
