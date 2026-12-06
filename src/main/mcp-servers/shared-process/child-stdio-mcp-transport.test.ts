import { once } from 'node:events'
import { spawnProcess } from '@orca/process-host'
import { expect, it, vi } from 'vitest'
import { ChildStdioMcpTransport } from './child-stdio-mcp-transport'

it('rejects a backpressured send when the child exits without reading it', async () => {
  const child = spawnProcess({
    program: process.env.ORCA_TEST_NODE_EXECUTABLE ?? process.execPath,
    args: ['-e', "process.stdout.write('ready\\n'); setInterval(() => {}, 1000)"],
    stdio: 'pipe',
    timeoutMs: null
  })
  const ready = once(child.stdout, 'data')
  const closed = once(child, 'close')
  child.stderr.resume()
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

it('detaches stdout on close so late child output is not delivered after onclose', async () => {
  const child = spawnProcess({
    program: process.env.ORCA_TEST_NODE_EXECUTABLE ?? process.execPath,
    args: [
      '-e',
      [
        'process.stdin.resume();',
        'process.stdin.on("end", () => {',
        '  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/after-close" }) + "\\n");',
        '  process.exit(0);',
        '});',
        'process.stdout.write("ready\\n");'
      ].join(' ')
    ],
    stdio: 'pipe',
    timeoutMs: null
  })
  const ready = once(child.stdout, 'data')
  const closed = once(child, 'close')
  child.stderr.resume()
  const onMessage = vi.fn()
  const onClose = vi.fn()
  const transport = new ChildStdioMcpTransport(child)
  transport.onmessage = onMessage
  transport.onclose = onClose
  await transport.start()
  try {
    await ready
    await transport.close()
    await closed
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(onMessage).not.toHaveBeenCalled()
  } finally {
    child.kill('SIGKILL')
    await closed
  }
})

it('stops delivering buffered messages once onmessage closes the transport', async () => {
  const child = spawnProcess({
    program: process.env.ORCA_TEST_NODE_EXECUTABLE ?? process.execPath,
    args: [
      '-e',
      [
        'const first = JSON.stringify({ jsonrpc: "2.0", method: "notifications/first" });',
        'const second = JSON.stringify({ jsonrpc: "2.0", method: "notifications/second" });',
        'process.stdout.write(first + "\\n" + second + "\\n");'
      ].join(' ')
    ],
    stdio: 'pipe',
    timeoutMs: null
  })
  const closed = once(child, 'close')
  child.stderr.resume()
  const received: string[] = []
  const onClose = vi.fn()
  const transport = new ChildStdioMcpTransport(child)
  transport.onclose = onClose
  transport.onmessage = (message) => {
    if ('method' in message) {
      received.push(message.method)
    }
    void transport.close()
  }
  await transport.start()
  try {
    await closed
    expect(received).toEqual(['notifications/first'])
    expect(onClose).toHaveBeenCalledTimes(1)
  } finally {
    child.kill('SIGKILL')
    await closed
  }
})

it('rejects duplicate start() and start() after close()', async () => {
  const child = spawnProcess({
    program: process.env.ORCA_TEST_NODE_EXECUTABLE ?? process.execPath,
    args: ['-e', 'setInterval(() => {}, 1000)'],
    stdio: 'pipe',
    timeoutMs: null
  })
  const closed = once(child, 'close')
  child.stderr.resume()
  const started = new ChildStdioMcpTransport(child)
  const closedFirst = new ChildStdioMcpTransport(child)
  try {
    await started.start()
    await expect(started.start()).rejects.toThrow(/already started/)

    await closedFirst.close()
    await expect(closedFirst.start()).rejects.toThrow(/closed/)
  } finally {
    await started.close()
    child.kill('SIGKILL')
    await closed
  }
})
