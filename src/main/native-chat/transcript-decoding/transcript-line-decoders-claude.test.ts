import { isNoiseMessage } from '../../../shared/native-chat/transcript/messages/native-chat-noise'
import { isNativeChatProviderTurnStart } from '../../../shared/native-chat/transcript/turns/native-chat-provider-turn-start'
import { describe, expect, it } from 'vitest'
import {
  decodeClaudeChatTranscriptLine,
  decodeClaudeTranscriptLine
} from './transcript-line-decoders-claude'

function compactBoundaryLine(isSidechain: boolean): string {
  return JSON.stringify({
    type: 'system',
    subtype: 'compact_boundary',
    uuid: 'b1',
    sessionId: 'session-1',
    timestamp: '2026-01-01T00:00:00.000Z',
    content: 'Conversation compacted',
    isSidechain,
    compactMetadata: { trigger: 'auto', preTokens: 120000 }
  })
}

describe.each([
  ['decodeClaudeTranscriptLine', decodeClaudeTranscriptLine],
  ['decodeClaudeChatTranscriptLine', decodeClaudeChatTranscriptLine]
])('%s compact boundaries', (_name, decode) => {
  it('decodes a main-chain boundary into one compaction status row', () => {
    const decoded = decode(compactBoundaryLine(false), 'fallback')
    expect(decoded).toMatchObject({ id: 'b1', role: 'system', source: 'transcript' })
    expect(decoded?.blocks).toEqual([
      {
        type: 'text',
        text: 'Context compacted',
        presentation: 'compaction',
        compaction: { tokensBefore: 120000 }
      }
    ])
  })

  it('drops a sidechain boundary', () => {
    expect(decode(compactBoundaryLine(true), 'fallback')).toBeNull()
  })
})

it('uses structured provenance for identical terminal mail and typed input', () => {
  const read = (fields: Record<string, unknown>) =>
    decodeClaudeChatTranscriptLine(
      JSON.stringify({
        type: 'user',
        message: {
          role: 'user',
          content:
            'Another Claude session sent a message:\n<cross-session-message>Ready</cross-session-message>'
        },
        ...fields
      }),
      'u'
    )!
  for (const kind of ['peer', 'task-notification', 'teammate', 'channel']) {
    expect(
      isNativeChatProviderTurnStart(read({ origin: { kind }, isMeta: true, turnOrigin: kind }))
    ).toBe(true)
  }
  expect(isNativeChatProviderTurnStart(read({ turnOrigin: 'system', isMeta: true }))).toBe(true)
  expect(isNoiseMessage(read({ origin: { kind: 'human' }, turnOrigin: 'human' }))).toBe(false)
  expect(isNoiseMessage(read({}))).toBe(true)
})
