import { describe, expect, it } from 'vitest'
import { decodeClaudeTranscriptLine } from './transcript-line-decoders-claude'

describe('decodeClaudeTranscriptLine', () => {
  it('decodes a compaction boundary as a compaction row with its saved sizes', () => {
    const line = JSON.stringify({
      type: 'system',
      subtype: 'compact_boundary',
      uuid: 'b1',
      sessionId: 's1',
      timestamp: '2026-11-25T10:00:02.000Z',
      compactMetadata: { trigger: 'manual', preTokens: 38625 }
    })
    expect(decodeClaudeTranscriptLine(line, 'fallback')).toMatchObject({
      id: 'b1',
      role: 'system',
      blocks: [
        {
          type: 'text',
          text: 'Context compacted',
          presentation: 'compaction',
          compaction: { tokensBefore: 38625 }
        }
      ],
      source: 'transcript'
    })
  })

  it('keeps an automatic boundary as a compaction row too', () => {
    const line = JSON.stringify({
      type: 'system',
      subtype: 'compact_boundary',
      uuid: 'b2',
      sessionId: 's1',
      compactMetadata: { trigger: 'auto', preTokens: 39559 }
    })
    expect(decodeClaudeTranscriptLine(line, 'fallback')?.blocks).toEqual([
      {
        type: 'text',
        text: 'Context compacted',
        presentation: 'compaction',
        compaction: { tokensBefore: 39559 }
      }
    ])
  })
})
