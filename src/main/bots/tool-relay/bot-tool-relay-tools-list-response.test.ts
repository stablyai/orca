import { afterEach, describe, expect, it } from 'vitest'
import { call, closeUpstreams, json, upstream } from './bot-tool-relay.test-fixtures'
import { streamRelayUpstreamResponse } from './bot-tool-relay-tools-list-response'

afterEach(closeUpstreams)

const PROGRESS =
  'data: {"jsonrpc":"2.0","method":"notifications/progress","params":{"progress":1,"progressToken":"t"}}'
const toolsList = (tags: string): string =>
  `event: message\r\ndata: {"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"search","inputSchema":{"type":"object","properties":{"tags":${tags}}}}]}}\r\n\r\n`

describe('streamRelayUpstreamResponse SSE normalization', () => {
  it.each([
    ['\\r\\n\\r | \\n', `${PROGRESS}\r\n\r`],
    ['\\r\\r | \\n', `${PROGRESS}\r\r`]
  ])('keeps a boundary split as %s with the event before it', async (_label, first) => {
    const rest = `\n${toolsList('{"type":"array"}')}`
    const relay = await upstream((seen, res) => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(Buffer.from(first))
          controller.enqueue(Buffer.from(rest))
          controller.close()
        }
      })
      const upstreamResponse = new Response(body, {
        headers: { 'content-type': 'text/event-stream' }
      })
      const reqBody = Buffer.from(seen.body)
      const signal = new AbortController().signal
      void streamRelayUpstreamResponse(res.req, res, upstreamResponse, reqBody, true, signal)
    })

    const response = await call(relay.url, {
      headers: json,
      body: '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'
    })

    expect(response.body).toBe(
      `${first}\n${toolsList('{"type":"array","items":{"type":"string"}}')}`
    )
  })

  it("drops a pattern Go's RE2 rejects from a response without array types", async () => {
    const relay = await upstream((seen, res) => {
      const upstreamResponse = new Response(toolsList('{"type":"string","pattern":"^(?!x)"}'), {
        headers: { 'content-type': 'text/event-stream' }
      })
      const signal = new AbortController().signal
      void streamRelayUpstreamResponse(
        res.req,
        res,
        upstreamResponse,
        Buffer.from(seen.body),
        true,
        signal
      )
    })

    const response = await call(relay.url, {
      headers: json,
      body: '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'
    })

    expect(response.body).toBe(toolsList('{"type":"string"}'))
  })
})
