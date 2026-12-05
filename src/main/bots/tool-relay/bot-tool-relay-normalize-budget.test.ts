import { describe, expect, it } from 'vitest'
import { findNextSseEventEnd, type SseScanState } from './bot-tool-relay-normalize-budget'

// Splits a stream of chunks into SSE events using the scanner, carrying state across chunks.
function splitEvents(chunks: string[]): string[] {
  const state: SseScanState = { afterCr: false, lineEnded: false }
  const events: string[] = []
  let pending = Buffer.alloc(0)
  for (const text of chunks) {
    const chunk = Buffer.from(text, 'utf8')
    let cursor = 0
    for (;;) {
      const end = findNextSseEventEnd(chunk, cursor, state)
      if (end === -1) {
        pending = Buffer.concat([pending, chunk.subarray(cursor)])
        break
      }
      pending = Buffer.concat([pending, chunk.subarray(cursor, end)])
      events.push(pending.toString('utf8'))
      pending = Buffer.alloc(0)
      cursor = end
    }
  }
  if (pending.length > 0) {
    events.push(pending.toString('utf8'))
  }
  return events
}

describe('findNextSseEventEnd', () => {
  it('keeps a CRLF boundary whole when the CR ends a chunk and the LF starts the next', () => {
    expect(splitEvents(['data: x\r\n\r', '\ndata: y\r\n\r\n'])).toEqual([
      'data: x\r\n\r\n',
      'data: y\r\n\r\n'
    ])
  })

  it('does not strand a trailing LF at the start of the next event', () => {
    const events = splitEvents(['data: x\r\n\r', '\ndata: y\r\n\r\n'])
    expect(events[1]).not.toMatch(/^\n/)
  })

  it('treats a CR at a chunk end as a boundary when the next chunk does not start with LF', () => {
    expect(splitEvents(['data: x\r\n\r', 'data: y\n\n'])).toEqual([
      'data: x\r\n\r',
      'data: y\n\n'
    ])
  })

  it('keeps a split bare CR CRLF pair whole across chunks', () => {
    expect(splitEvents(['a\r\r', '\nb\n\n'])).toEqual(['a\r\r\n', 'b\n\n'])
  })

  it('still splits a CRLF boundary delivered in one chunk', () => {
    expect(splitEvents(['data: x\r\n\r\ndata: y\r\n\r\n'])).toEqual([
      'data: x\r\n\r\n',
      'data: y\r\n\r\n'
    ])
  })

  it('handles a CRLF boundary split one byte at a time', () => {
    const input = 'a\n\nb\r\n\r\nc\r\r\n'
    expect(splitEvents(input.split(''))).toEqual(['a\n\n', 'b\r\n\r\n', 'c\r\r\n'])
  })
})
