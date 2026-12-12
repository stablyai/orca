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
        compaction: {
          evidence: { provider: 'Claude', measurement: 'boundary', trigger: 'auto' },
          tokensBefore: 120000
        }
      }
    ])
  })

  it('drops a sidechain boundary', () => {
    expect(decode(compactBoundaryLine(true), 'fallback')).toBeNull()
  })
})
