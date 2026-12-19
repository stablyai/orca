import { describe, expect, it } from 'vitest'
import type { NativeChatMessage } from '../../../shared/native-chat/native-chat-types'
import { decodeClaudeTranscriptLine } from './transcript-line-decoders-claude'

function decode(content: unknown[], onReasoning?: (message: NativeChatMessage) => void) {
  return decodeClaudeTranscriptLine(
    JSON.stringify({ type: 'assistant', uuid: 'row', message: { role: 'assistant', content } }),
    'fallback',
    onReasoning
  )
}

describe('Claude narration in saved transcripts', () => {
  it('keeps the user-directed narration and tool call and emits the private thought separately', () => {
    const reasoning: NativeChatMessage[] = []
    const message = decode(
      [
        {
          type: 'thinking',
          thinking: 'Check prerequisites.',
          signature: 'CAQSFQoQCBIYAjgBQgh0aGlua2luZxIBAA=='
        },
        {
          type: 'thinking',
          thinking: 'Run the setup script in your terminal.',
          signature: 'CAQSFgoRCBIYAjgBQgluYXJyYXRpb24SAQA='
        },
        { type: 'tool_use', id: 'call', name: 'Bash', input: {} }
      ],
      (row) => reasoning.push(row)
    )
    expect(reasoning).toMatchObject([
      {
        id: 'row:reasoning',
        role: 'reasoning',
        blocks: [{ type: 'text', text: 'Check prerequisites.' }]
      }
    ])
    expect(message).toMatchObject({
      role: 'assistant',
      blocks: [
        {
          type: 'text',
          text: 'Run the setup script in your terminal.',
          presentation: 'narration'
        },
        { type: 'tool-call', name: 'Bash', callId: 'call', input: {} }
      ]
    })
  })

  it('does not treat the word narration in an unrecognized signature as a subtype', () => {
    expect(
      decode([{ type: 'thinking', thinking: 'Check prerequisites.', signature: 'bmFycmF0aW9u' }])
    ).toMatchObject({
      role: 'reasoning',
      blocks: [{ type: 'text', text: 'Check prerequisites.' }]
    })
  })
})
