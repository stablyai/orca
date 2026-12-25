import { expect, it } from 'vitest'
import { decodeDshTranscriptLine } from './dsh-session-transcript'

it('keeps tool result indentation without doubling newlines between parts', () => {
  const line = JSON.stringify({
    type: 'tool/result',
    data: {
      message: {
        toolCallId: 'call-1',
        content: [
          { type: 'text', text: '  1\tx\n' },
          { type: 'text', text: '  2\ty' }
        ]
      }
    }
  })
  expect(decodeDshTranscriptLine(line)?.message.blocks).toEqual([
    { type: 'tool-result', callId: 'call-1', output: '  1\tx\n  2\ty', isError: false }
  ])
})
