import { EventEmitter, once } from 'node:events'
import { PassThrough, Writable } from 'node:stream'
import { spawnProcess } from '@orca/process-host'
import { ErrorCode, ResultSchema } from '@modelcontextprotocol/sdk/types.js'
import { expect, it, vi } from 'vitest'
import { ChildMessageNotSentError, ChildStdioMcpTransport } from './child-stdio-mcp-transport'
import { McpPeer } from './shared-mcp-peer'

function spawnNode(script: string) {
  const child = spawnProcess({
    program: process.env.ORCA_TEST_NODE_EXECUTABLE ?? process.execPath,
    args: ['-e', script],
    stdio: 'pipe',
    timeoutMs: null
  })
  child.stderr.resume()
  return child
}

it('rejects a backpressured send when the child exits without reading it', async () => {
  const child = spawnNode("process.stdout.write('ready\\n'); setInterval(() => {}, 1000)")
  const ready = once(child.stdout, 'data')
  const closed = once(child, 'close')
  const transport = new ChildStdioMcpTransport(child)
  await transport.start()
  try {
    await ready
    const sent = transport.send({
      jsonrpc: '2.0',
      method: 'notifications/test',
      params: { text: 'x'.repeat(8 * 1024 * 1024) }
    })
    child.kill('SIGKILL')
    await expect(sent).rejects.toBeInstanceOf(Error)
  } finally {
    child.kill('SIGKILL')
    await closed
  }
})

it('closes when the child ends its stdout but keeps running', async () => {
  const child = spawnNode(
    "process.stdin.once('data', () => require('node:fs').closeSync(1)); setInterval(() => {}, 1000)"
  )
  const closed = once(child, 'close')
  const peer = new McpPeer()
  try {
    await peer.connect(new ChildStdioMcpTransport(child))
    const reply = peer.request({ method: 'tools/list' }, ResultSchema)
    await expect(reply).rejects.toMatchObject({ code: ErrorCode.ConnectionClosed })
    expect(child.exitCode).toBeNull()
  } finally {
    child.kill('SIGKILL')
    await closed
  }
})

it('retires the child once a write to it fails', async () => {
  const stdin = new Writable({
    write(_chunk, _encoding, callback) {
      callback(new Error('EPIPE'))
    }
  })
  const child = Object.assign(new EventEmitter(), { stdin, stdout: new PassThrough() })
  const transport = new ChildStdioMcpTransport(child as never)
  const onclose = vi.fn()
  transport.onclose = onclose
  transport.onerror = () => {}
  await transport.start()

  await expect(
    transport.send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: {} })
  ).rejects.toThrow('EPIPE')
  expect(onclose).toHaveBeenCalledOnce()
  await expect(
    transport.send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: {} })
  ).rejects.toBeInstanceOf(ChildMessageNotSentError)
})
