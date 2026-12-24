import { describe, expect, it } from 'vitest'
import { decodeGrokTranscriptLine } from './transcript-line-decoders-grok'

describe('decodeGrokTranscriptLine', () => {
  it('decodes Grok 2.0 role/message records alongside legacy type records', () => {
    const userMsg = decodeGrokTranscriptLine(
      JSON.stringify({
        role: 'user',
        message: {
          content: [{ type: 'text', text: '<user_query>\nCheck CI failures\n</user_query>' }]
        }
      }),
      'line-0'
    )
    expect(userMsg).toEqual({
      id: 'line-0',
      role: 'user',
      blocks: [{ type: 'text', text: 'Check CI failures' }],
      timestamp: null,
      source: 'transcript'
    })

    const assistantMsg = decodeGrokTranscriptLine(
      JSON.stringify({
        role: 'assistant',
        message: {
          content: [
            { type: 'text', text: 'Looking into the workflow.' },
            { type: 'tool_use', id: 'call_1', name: 'Shell', input: { command: 'gh run list' } }
          ]
        }
      }),
      'line-1'
    )
    expect(assistantMsg).toEqual({
      id: 'line-1',
      role: 'assistant',
      blocks: [
        { type: 'text', text: 'Looking into the workflow.' },
        { type: 'tool-call', name: 'Shell', input: { command: 'gh run list' }, callId: 'call_1' }
      ],
      timestamp: null,
      source: 'transcript'
    })

    // Bootstrap context rows remain filtered out in Grok 2.0 format.
    const bootstrapMsg = decodeGrokTranscriptLine(
      JSON.stringify({
        role: 'user',
        message: {
          content: [{ type: 'text', text: '<user_info>macOS</user_info><rules>strict</rules>' }]
        }
      }),
      'line-2'
    )
    expect(bootstrapMsg).toBeNull()

    // Legacy Grok 1.x records still decode identically.
    const legacyMsg = decodeGrokTranscriptLine(
      JSON.stringify({ type: 'assistant', content: 'Legacy reply', id: 'm1' }),
      'line-3'
    )
    expect(legacyMsg).toEqual({
      id: 'line-3:m1',
      role: 'assistant',
      blocks: [{ type: 'text', text: 'Legacy reply' }],
      timestamp: null,
      source: 'transcript'
    })
  })

  it('keeps the leading indent of saved Grok reasoning text', () => {
    expect(
      decodeGrokTranscriptLine(
        JSON.stringify({ type: 'reasoning', text: '\n  indented reasoning\n    child\n' }),
        'r-0'
      )
    ).toEqual({
      id: 'r-0',
      role: 'reasoning',
      blocks: [{ type: 'text', text: '  indented reasoning\n    child' }],
      timestamp: null,
      source: 'transcript'
    })
  })
})
