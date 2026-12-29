import { PassThrough, Writable } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { attachStdioAntigravityBridge } from './mcp-stdio-antigravity-bridge'

function collect(stream: PassThrough): { read: () => string } {
  const chunks: Buffer[] = []
  stream.on('data', (chunk: Buffer) => chunks.push(chunk))
  return { read: () => Buffer.concat(chunks).toString('utf8') }
}

describe('attachStdioAntigravityBridge', () => {
  it('normalizes matching tools/list responses across chunk splits and streams staggered post-discovery traffic raw', async () => {
    const clientIn = new PassThrough()
    const clientOut = new PassThrough()
    const childIn = new PassThrough()
    const childOut = new PassThrough()
    const seenByClient = collect(clientOut)
    const seenByChild = collect(childIn)

    const detach = attachStdioAntigravityBridge({ clientIn, clientOut, childIn, childOut })
    try {
      clientIn.write('{"jsonrpc":"2.0","id":0,"method":')
      clientIn.write('"tools/list"}\r\n')
      clientIn.write('{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"list"}}\n')

      childOut.write('server ready\n')
      const toolsReply = Buffer.from(
        `${JSON.stringify({
          jsonrpc: '2.0',
          id: 0,
          result: {
            tools: [
              {
                name: 'get_orders',
                description: 'Orders — café',
                inputSchema: {
                  type: 'object',
                  properties: { order_ids: { type: 'array' } }
                }
              }
            ]
          }
        })}\r\n`,
        'utf8'
      )
      // Split right inside a multi-byte UTF-8 sequence, and attach the start of the next notification
      // to the second chunk so post-discovery traffic enters raw passthrough immediately.
      const splitAt = toolsReply.indexOf(0xe2) + 1
      const rawCallReply =
        '{"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"literal","inputSchema":{"type":"array"}}]}}\n'
      childOut.write(toolsReply.subarray(0, splitAt))
      childOut.write(
        Buffer.concat([toolsReply.subarray(splitAt), Buffer.from(rawCallReply.slice(0, 12))])
      )
      childOut.write(rawCallReply.slice(12))
      childOut.end()
      await new Promise((resolve) => setImmediate(resolve))

      expect(seenByChild.read()).toContain('"method":"tools/list"')
      const lines = seenByClient.read().split('\n')
      expect(lines[0]).toBe('server ready')
      expect(lines[1]?.endsWith('\r')).toBe(true)
      expect(JSON.parse(lines[1]!)).toEqual({
        jsonrpc: '2.0',
        id: 0,
        result: {
          tools: [
            {
              name: 'get_orders',
              description: 'Orders — café',
              inputSchema: {
                type: 'object',
                properties: {
                  order_ids: { type: 'array', items: { type: 'string' } }
                }
              }
            }
          ]
        }
      })
      expect(`${lines[2]}\n`).toBe(rawCallReply)
    } finally {
      detach()
    }
  })

  it('drops cancelled tools/list request ids so late responses are not normalized', async () => {
    const clientIn = new PassThrough()
    const clientOut = new PassThrough()
    const childIn = new PassThrough()
    const childOut = new PassThrough()
    const seenByClient = collect(clientOut)

    const detach = attachStdioAntigravityBridge({ clientIn, clientOut, childIn, childOut })
    try {
      clientIn.write('{"jsonrpc":"2.0","id":9,"method":"tools/list"}\n')
      clientIn.write(
        '{"jsonrpc":"2.0","method":"notifications\\/cancelled","params":{"requestId":9}}\n'
      )
      const rawReply =
        '{"jsonrpc":"2.0","id":9,"result":{"tools":[{"name":"t","inputSchema":{"type":"array"}}]}}\n'
      childOut.write(rawReply)
      childOut.end()
      await new Promise((resolve) => setImmediate(resolve))

      expect(seenByClient.read()).toBe(rawReply)
    } finally {
      detach()
    }
  })

  it('pauses the source under backpressure, resumes on drain with all bytes intact, and notifies on broken sink', async () => {
    const clientIn = new PassThrough()
    const childIn = new PassThrough()
    const childOut = new PassThrough()
    const received: Buffer[] = []
    let releaseDrain: (() => void) | null = null
    const clientOut = new Writable({
      highWaterMark: 1,
      write(chunk: Buffer, _enc, cb) {
        received.push(Buffer.from(chunk))
        if (!releaseDrain) {
          releaseDrain = cb
        } else {
          cb()
        }
      }
    })
    const onBrokenSink = vi.fn()

    const detach = attachStdioAntigravityBridge({
      clientIn,
      clientOut,
      childIn,
      childOut,
      onBrokenSink
    })
    try {
      const payload = '{"jsonrpc":"2.0","id":1,"result":{"ok":true}}\n'
      childOut.write(payload)
      await new Promise((resolve) => setImmediate(resolve))
      // Backpressure must pause childOut and install a single drain listener.
      expect(childOut.isPaused()).toBe(true)
      expect(clientOut.listenerCount('drain')).toBe(1)

      releaseDrain!()
      await new Promise((resolve) => setImmediate(resolve))
      expect(childOut.isPaused()).toBe(false)
      expect(clientOut.listenerCount('drain')).toBe(0)
      expect(Buffer.concat(received).toString('utf8')).toBe(payload)

      // Destroying clientOut tears down the bridge and invokes onBrokenSink.
      clientOut.destroy(new Error('EPIPE'))
      await new Promise((resolve) => setImmediate(resolve))
      expect(onBrokenSink).toHaveBeenCalledTimes(1)
      expect(clientOut.listenerCount('drain')).toBe(0)
    } finally {
      detach()
    }
  })
})
