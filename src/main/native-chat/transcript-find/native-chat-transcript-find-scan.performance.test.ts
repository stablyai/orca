import { expect, it, vi } from 'vitest'
import * as findText from '../../../shared/native-chat/find/native-chat-find-text'
import { decodeClaudeChatTranscriptLine } from '../transcript-decoding/transcript-line-decoders-claude'
import { NativeChatTranscriptFindScan } from './native-chat-transcript-find-scan'
import { selectNativeChatFindMatch } from '../../../shared/native-chat/find/native-chat-session-find'

// Perf contract (STA-15961): whole-chat find decodes each transcript record once and parses
// markdown only for the messages that can hold the query, so a search grows with the chat's
// length, never with its length times its parse cost.

function transcript(turns: number): Buffer {
  const lines: string[] = []
  for (let turn = 0; turn < turns; turn += 1) {
    lines.push(
      JSON.stringify({
        type: 'user',
        uuid: `u${turn}`,
        timestamp: '2026-11-20T00:00:00.000Z',
        message: { role: 'user', content: `Question ${turn} about the queue` }
      }),
      JSON.stringify({
        type: 'assistant',
        uuid: `a${turn}`,
        timestamp: '2026-11-20T00:00:01.000Z',
        message: {
          role: 'assistant',
          content: [
            { type: 'text', text: turn === 7 ? 'The **retry budget** is 3.' : `Answer ${turn}.` }
          ]
        }
      })
    )
  }
  return Buffer.from(`${lines.join('\n')}\n`)
}

function search(turns: number): { decoded: number; parsed: number; matches: number } {
  const decode = vi.fn(decodeClaudeChatTranscriptLine)
  const parse = vi.spyOn(findText, 'nativeChatFindSegments')
  try {
    const scan = new NativeChatTranscriptFindScan('/chats/session.jsonl', decode, 'retry budget')
    const bytes = transcript(turns)
    // Fed in uneven pieces, as file reads arrive.
    for (let at = 0; at < bytes.length; at += 4093) {
      scan.push(bytes.subarray(at, at + 4093))
    }
    const { documents } = scan.end()
    return {
      decoded: decode.mock.calls.length,
      parsed: parse.mock.calls.length,
      matches: documents.reduce((sum, document) => sum + document.count, 0)
    }
  } finally {
    parse.mockRestore()
  }
}

it('decodes each record once and parses only messages that can match, at N and 10N', () => {
  expect(search(100)).toEqual({ decoded: 200, parsed: 1, matches: 1 })
  expect(search(1000)).toEqual({ decoded: 2000, parsed: 1, matches: 1 })
})

it('decodes only the appended records and returns a bounded match window at N and 10N', () => {
  for (const turns of [100, 1000]) {
    const decode = vi.fn(decodeClaudeChatTranscriptLine)
    const scan = new NativeChatTranscriptFindScan('/chats/session.jsonl', decode, 'queue')
    scan.push(transcript(turns))
    const first = selectNativeChatFindMatch(scan.snapshot().documents, { index: 0 })
    expect(first.totalMatches).toBe(turns)
    expect(first.navigation).toHaveLength(17)
    expect(first.navigation.map((entry) => entry.startIndex)).toEqual([
      ...Array.from({ length: 8 }, (_, index) => turns - 8 + index),
      ...Array.from({ length: 9 }, (_, index) => index)
    ])
    decode.mockClear()
    const appended = Buffer.from(
      `${JSON.stringify({
        type: 'user',
        uuid: 'new-message',
        message: { role: 'user', content: 'The queue grew' }
      })}\n`
    )
    scan.push(appended)
    const result = selectNativeChatFindMatch(scan.snapshot().documents, {
      messageAnchor: 'new-message'
    })
    expect(decode).toHaveBeenCalledTimes(1)
    expect(result.totalMatches).toBe(turns + 1)
    expect(result.match).toEqual({ entryId: 'new-message', occurrence: 0 })
  }
})
