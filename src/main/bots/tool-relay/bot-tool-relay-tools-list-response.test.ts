import { createServer, type Server } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { findNextSseEventEnd, type SseScanState } from './bot-tool-relay-normalize-budget'
import { streamRelayUpstreamResponse } from './bot-tool-relay-tools-list-response'

function splitSseChunks(chunks: readonly string[]): string[] {
  const state: SseScanState = {
    afterCr: false,
    lineEnded: false,
    pendingTrailingLf: false
  }
  const events: string[] = []
  let buffered: Buffer[] = []
  for (const raw of chunks) {
    const chunk = Buffer.from(raw, 'utf8')
    let cursor = 0
    while (cursor < chunk.length) {
      if (state.pendingTrailingLf) {
        state.pendingTrailingLf = false
        if (chunk[cursor] === 0x0a) {
          events[events.length - 1] += '\n'
          cursor += 1
          continue
        }
      }
      const end = findNextSseEventEnd(chunk, cursor, state)
      if (end === -1) {
        buffered.push(Buffer.from(chunk.subarray(cursor)))
        break
      }
      const segment = chunk.subarray(cursor, end)
      cursor = end
      const assembled = buffered.length === 0 ? segment : Buffer.concat([...buffered, segment])
      buffered = []
      events.push(assembled.toString('utf8'))
    }
  }
  if (buffered.length > 0) {
    events.push(Buffer.concat(buffered).toString('utf8'))
  }
  return events
}

let server: Server | undefined

afterEach(async () => {
  if (!server) {
    return
  }
  const closing = server
  server = undefined
  await new Promise<void>((resolve) => closing.close(() => resolve()))
})

describe('findNextSseEventEnd', () => {
  it('emits at a chunk-trailing CR and flags a split trailing LF for the next chunk', () => {
    const state: SseScanState = {
      afterCr: false,
      lineEnded: false,
      pendingTrailingLf: false
    }
    const first = Buffer.from('event: message\r\ndata: {"id":1}\r\n\r', 'utf8')
    expect(findNextSseEventEnd(first, 0, state)).toBe(first.length)
    expect(state.pendingTrailingLf).toBe(true)

    expect(
      splitSseChunks([
        'event: message\r\ndata: {"id":1}\r\n\r',
        '\nevent: message\r\ndata: {"id":2}\r\n\r\n'
      ])
    ).toEqual(['event: message\r\ndata: {"id":1}\r\n\r\n', 'event: message\r\ndata: {"id":2}\r\n\r\n'])
  })

  it('handles mixed CRLF+CR, CR+CRLF, and byte-by-byte streams across chunks', () => {
    expect(
      splitSseChunks([
        'event: message\r\ndata: {"id":1}\r\n\r',
        'event: message\r\ndata: {"id":2}\r\n\r\n'
      ])
    ).toEqual(['event: message\r\ndata: {"id":1}\r\n\r', 'event: message\r\ndata: {"id":2}\r\n\r\n'])

    expect(splitSseChunks(['data: 1\r\r', '\ndata: 2\r\n\r\n'])).toEqual([
      'data: 1\r\r\n',
      'data: 2\r\n\r\n'
    ])

    const wire = 'event: message\r\ndata: 1\r\n\r\nevent: message\r\ndata: 2\r\n\r\n'
    expect(splitSseChunks(Array.from(wire))).toEqual([
      'event: message\r\ndata: 1\r\n\r\n',
      'event: message\r\ndata: 2\r\n\r\n'
    ])
  })
})

describe('streamRelayUpstreamResponse SSE normalization', () => {
  it('preserves CRLF framing without inserting a blank line when a tools/list response follows a split CRLF boundary', async () => {
    const requestBody = Buffer.from(
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
      'utf8'
    )
    const sseChunks = [
      'event: message\r\ndata: {"jsonrpc":"2.0","method":"notifications/progress","params":{"progress":1,"progressToken":"t"}}\r\n\r',
      '\nevent: message\r\ndata: {"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"search","inputSchema":{"type":"object","properties":{"tags":{"type":"array"}}}}]}}\r\n\r\n'
    ]

    server = createServer((req, res) => {
      const upstream = new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            for (const chunk of sseChunks) {
              controller.enqueue(Buffer.from(chunk, 'utf8'))
            }
            controller.close()
          }
        }),
        { status: 200, headers: { 'content-type': 'text/event-stream' } }
      )
      const abort = new AbortController()
      void streamRelayUpstreamResponse(req, res, upstream, requestBody, true, abort.signal)
    })

    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') {
      throw new Error('Expected ephemeral TCP server address')
    }

    const response = await fetch(`http://127.0.0.1:${address.port}/`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: requestBody
    })
    const output = await response.text()

    expect(output).not.toContain('\r\n\r\r\n')
    expect(output).toContain(
      '\r\n\r\nevent: message\r\ndata: {"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"search","inputSchema":{"type":"object","properties":{"tags":{"type":"array","items":{"type":"string"}}}}}]}}\r\n\r\n'
    )
  })

  it('delivers a CR-terminated tools/list event immediately while the upstream stream stays open', async () => {
    const requestBody = Buffer.from(
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
      'utf8'
    )
    const event =
      'event: message\rdata: {"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"search","inputSchema":{"type":"object","properties":{"tags":{"type":"array"}}}}]}}\r\r'
    let closeUpstream: (() => void) | undefined

    server = createServer((req, res) => {
      const upstream = new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(Buffer.from(event, 'utf8'))
            closeUpstream = () => controller.close()
          }
        }),
        { status: 200, headers: { 'content-type': 'text/event-stream' } }
      )
      const abort = new AbortController()
      void streamRelayUpstreamResponse(req, res, upstream, requestBody, true, abort.signal)
    })

    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') {
      throw new Error('Expected ephemeral TCP server address')
    }

    const response = await fetch(`http://127.0.0.1:${address.port}/`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: requestBody
    })
    const reader = response.body!.getReader()
    try {
      const decoder = new TextDecoder()
      let received = ''
      while (!received.includes('\r\r')) {
        const { done, value } = await reader.read()
        if (done) {
          break
        }
        received += decoder.decode(value, { stream: true })
      }

      expect(received).toBe(
        'event: message\rdata: {"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"search","inputSchema":{"type":"object","properties":{"tags":{"type":"array","items":{"type":"string"}}}}}]}}\r\r'
      )
    } finally {
      closeUpstream?.()
      await reader.cancel().catch(() => {})
    }
  })
})
