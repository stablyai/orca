import { createConnection } from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { UnixSocketTransport } from './unix-socket-transport'

let cleanup: (() => Promise<void>) | null = null
afterEach(async () => {
  await cleanup?.()
  cleanup = null
})

async function startTransport(onAbort: () => void): Promise<string> {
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
    reply('{"frame":1}')
    reply('{"frame":2}')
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
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(aborted).toBe(false)
  socket.destroy()
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(aborted).toBe(true)
})
