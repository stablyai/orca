import { describe, expect, it } from 'vitest'
import { sseAnswer } from './mcp-skills-sse'

function openStream(chunks: string[]): Response {
  const encoder = new TextEncoder()
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const chunk of chunks) {
          controller.enqueue(encoder.encode(chunk))
        }
        // Never closed: the answer has to come from the events already sent.
      }
    })
  )
}

const answer = { jsonrpc: '2.0', id: 3, result: { ok: true } }

describe('sseAnswer', () => {
  it.each([
    ['LF', ['data: ', JSON.stringify(answer), '\n\n']],
    ['CR only', [`data: ${JSON.stringify(answer)}\r\r`]],
    ['CRLF split across chunks', [`data: ${JSON.stringify(answer)}\r`, '\n\r', '\n']],
    [
      'a lone LF chunk after CR, then a blank line',
      [`data: ${JSON.stringify(answer)}\r`, '\n', '\n']
    ]
  ])('returns the matching answer from a stream that stays open (%s)', async (_label, chunks) => {
    expect(await sseAnswer(openStream(chunks), 3, 1024)).toEqual(answer)
  })

  it('skips events for other requests', async () => {
    const other = { jsonrpc: '2.0', id: 9, result: {} }
    const response = openStream([
      `data: ${JSON.stringify(other)}\n\n`,
      `data: ${JSON.stringify(answer)}\n\n`
    ])
    expect(await sseAnswer(response, 3, 1024)).toEqual(answer)
  })
})
