import { describe, expect, it } from 'vitest'
import { NATIVE_CHAT_ADVISOR_PRESENTATION } from '../../../shared/native-chat/transcript/notices/native-chat-notice'
import { decodeOmpTranscriptLine } from './transcript-line-decoders-omp'

describe('decodeOmpTranscriptLine', () => {
  it('decodes an advisor card as an advisor aside from its notes', () => {
    const line = JSON.stringify({
      type: 'custom_message',
      id: 'a1',
      customType: 'advisor',
      display: true,
      content: '<advisory>check callers</advisory>',
      details: { notes: [{ advisor: 'Reviewer', severity: 'concern', note: 'check callers' }] }
    })
    expect(decodeOmpTranscriptLine(line, 'fallback')?.blocks).toEqual([
      {
        type: 'text',
        text: 'Reviewer (concern): check callers',
        presentation: NATIVE_CHAT_ADVISOR_PRESENTATION
      }
    ])
  })

  it('preserves callId on toolCall and toolResult blocks for pairing in imported history', () => {
    const callLine = JSON.stringify({
      type: 'message',
      id: 'm1',
      message: {
        role: 'assistant',
        content: [
          {
            type: 'toolCall',
            id: 'call_42',
            name: 'bash',
            arguments: { command: 'ls -la' }
          }
        ]
      }
    })
    const resultLine = JSON.stringify({
      type: 'message',
      id: 'm2',
      message: {
        role: 'toolResult',
        toolCallId: 'call_42',
        toolName: 'bash',
        content: [{ type: 'text', text: 'README.md' }],
        isError: false
      }
    })
    expect(decodeOmpTranscriptLine(callLine, 'fallback')?.blocks).toEqual([
      {
        type: 'tool-call',
        name: 'bash',
        input: { command: 'ls -la' },
        callId: 'call_42'
      }
    ])
    expect(decodeOmpTranscriptLine(resultLine, 'fallback')?.blocks).toEqual([
      {
        type: 'tool-result',
        output: 'README.md',
        callId: 'call_42'
      }
    ])
  })
})
