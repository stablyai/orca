import { createConnection, type Socket } from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { UnixSocketTransport } from './unix-socket-transport'

let transport: UnixSocketTransport | null = null
let dir: string | null = null

afterEach(async () => {
  await transport?.stop()
  if (dir) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function connected(endpoint: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(endpoint, () => resolve(socket))
    socket.once('error', reject)
  })
}

it('runs a request only while its caller still waits for the reply', async () => {
  dir = mkdtempSync(join(tmpdir(), 'orca-unix-transport-'))
  const windows = process.platform === 'win32'
  const endpoint = windows ? `\\\\.\\pipe\\orca-transport-${process.pid}` : join(dir, 'rpc.sock')
  const dispatched: string[] = []
  transport = new UnixSocketTransport({ endpoint, kind: windows ? 'named-pipe' : 'unix' })
  transport.onMessage((message, reply) => {
    dispatched.push(message)
    reply('{"ok":true}')
  })
  await transport.start()

  // A caller that gave up while main was stalled; end() flushes its request before the close on every platform.
  const gone = await connected(endpoint)
  gone.end('gone\n')

  const live = await connected(endpoint)
  const answer = new Promise<string>((resolve) => live.once('data', (d) => resolve(String(d))))
  live.write('live\n')
  expect(await answer).toBe('{"ok":true}\n')
  live.destroy()
  gone.destroy()

  expect(dispatched).toEqual(['live'])
})
