import { PassThrough, type Readable, Writable } from 'node:stream'
import { expect, it, vi } from 'vitest'
import { serveNoTools } from './mcp-stdio-server'

async function serveWithBrokenOutput(error: Error): Promise<void> {
  const input = new PassThrough()
  const output = new Writable({
    // Keep close from masking a missed error.
    autoDestroy: false,
    write(_chunk, _encoding, callback) {
      queueMicrotask(() => callback(error))
    }
  })
  const stdio: { stdin: Readable; stdout: Writable } = process
  using _stdin = vi.spyOn(stdio, 'stdin', 'get').mockReturnValue(input)
  using _stdout = vi.spyOn(stdio, 'stdout', 'get').mockReturnValue(output)
  const listeners = () => [
    input.eventNames(),
    output.eventNames(),
    process.listeners('SIGINT'),
    process.listeners('SIGTERM')
  ]
  const before = listeners()
  const serving = serveNoTools('1.0.0')
  input.write('{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n')
  try {
    await serving
  } finally {
    expect(input.destroyed).toBe(false)
    expect(listeners()).toEqual(before)
  }
}

it('shuts down cleanly on stdout EPIPE while stdin stays open', async () => {
  const error = Object.assign(new Error('broken pipe'), { code: 'EPIPE' })
  await expect(serveWithBrokenOutput(error)).resolves.toBeUndefined()
})

it('propagates stdout EIO while stdin stays open', async () => {
  const error = Object.assign(new Error('write failed'), { code: 'EIO' })
  await expect(serveWithBrokenOutput(error)).rejects.toBe(error)
})
