import { expect, it } from 'vitest'
import { nativeChatDecodedMessages } from './transcript-decoded-line'
import { decodeClaudeTranscriptRows } from './transcript-line-decoders-claude'

function rows(content: unknown[]) {
  const line = JSON.stringify({
    type: 'assistant',
    uuid: 'row',
    message: { role: 'assistant', content }
  })
  return nativeChatDecodedMessages(decodeClaudeTranscriptRows(line, 'fallback')).map(
    ({ id, role, blocks }) => ({ id, role, blocks })
  )
}

it('splits narration, private thinking and the tool call of one saved record into rows', () => {
  expect(
    rows([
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
    ])
  ).toEqual([
    { id: 'row:0', role: 'reasoning', blocks: [{ type: 'text', text: 'Check prerequisites.' }] },
    {
      id: 'row:1',
      role: 'assistant',
      blocks: [
        {
          type: 'text',
          text: 'Run the setup script in your terminal.',
          presentation: 'narration'
        }
      ]
    },
    {
      id: 'row',
      role: 'assistant',
      blocks: [{ type: 'tool-call', name: 'Bash', callId: 'call', input: {} }]
    }
  ])
})

it('keeps a thought private when its signature only happens to contain the word narration', () => {
  expect(
    rows([{ type: 'thinking', thinking: 'Check prerequisites.', signature: 'bmFycmF0aW9u' }])
  ).toEqual([
    { id: 'row', role: 'reasoning', blocks: [{ type: 'text', text: 'Check prerequisites.' }] }
  ])
})
