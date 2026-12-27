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
})

describe('decodeClaudeTranscriptLine leading system reminders', () => {
  const reminder = '<system-reminder>\nLinked sessions now\n</system-reminder>\n\n'
  const decodedText = (content: unknown) =>
    decodeClaudeTranscriptLine(
      JSON.stringify({ type: 'user', uuid: 'u1', message: { role: 'user', content } }),
      'fallback'
    )?.blocks

  it('keeps the prompt typed after a reminder', () => {
    const typed = [{ type: 'text', text: '31-40' }]
    expect(decodedText(`${reminder}31-40`)).toEqual(typed)
    expect(
      decodedText([
        { type: 'text', text: reminder },
        { type: 'text', text: '31-40' }
      ])
    ).toEqual(typed)
  })

  it('leaves a reminder-only turn recognizable as noise', () => {
    expect(decodedText(reminder)).toEqual([{ type: 'text', text: reminder }])
  })
})

describe('Claude narration', () => {
  const NARRATION = 'CAQSFgoRCBIYAjgBQgluYXJyYXRpb24SAQA='
  const THINKING = 'CAQSFQoQCBIYAjgBQgh0aGlua2luZxIBAA=='
  const decoded = (...signatures: string[]) =>
    decodeClaudeTranscriptLine(
      JSON.stringify({
        type: 'assistant',
        uuid: 'row',
        message: {
          role: 'assistant',
          content: signatures.map((signature) => ({
            type: 'thinking',
            thinking: 'Text',
            signature
          }))
        }
      }),
      'fallback'
    )
  const plain = { type: 'text', text: 'Text' }

  it('marks a record signed as narration and leaves it a reasoning row', () => {
    expect(decoded(NARRATION)).toMatchObject({
      role: 'reasoning',
      blocks: [{ ...plain, presentation: 'narration' }]
    })
  })

  it.each([
    ['a private thought', [THINKING], [plain]],
    ['a signature that only contains the word', ['bmFycmF0aW9u'], [plain]],
    ['a truncated signature', [NARRATION.slice(0, 16)], [plain]],
    ['a record that mixes in a private thought', [NARRATION, THINKING], [plain, plain]]
  ])('never marks %s', (_name, signatures, blocks) => {
    expect(decoded(...signatures)).toMatchObject({ role: 'reasoning' })
    expect(decoded(...signatures)?.blocks).toEqual(blocks)
  })
})
