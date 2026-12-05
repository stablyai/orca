import { createServer, type Server } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { findNextSseEventEnd, type SseScanState } from './bot-tool-relay-normalize-budget'
import { streamRelayUpstreamResponse } from './bot-tool-relay-tools-list-response'

function splitSseChunks(chunks: readonly string[]): string[] {
  const state: SseScanState = {
    afterCr: false,
    lineEnded: false,
    pendingCrEventEnd: false
  }
  const events: string[] = []
  let buffered: Buffer[] = []
  for (const raw of chunks) {
    const chunk = Buffer.from(raw, 'utf8')
    let cursor = 0
    while (cursor < chunk.length) {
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
  it('keeps a chunk-split CRLF event terminator attached to the first event', () => {
    expect(
      splitSseChunks([
        'event: message\r\ndata: {"id":1}\r\n\r',
        '\nevent: message\r\ndata: {"id":2}\r\n\r\n'
      ])
    ).toEqual(['event: message\r\ndata: {"id":1}\r\n\r\n', 'event: message\r\ndata: {"id":2}\r\n\r\n'])
  })

  it('handles mixed CRLF+CR and CR+CRLF boundaries across chunks and byte-by-byte streams', () => {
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
})
