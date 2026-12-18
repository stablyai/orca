import { createConnection } from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { UnixSocketTransport } from './unix-socket-transport'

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
