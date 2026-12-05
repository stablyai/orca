import type { NativeChatMessage } from '../../src/shared/native-chat/native-chat-types'

export function mockOpenQuestionTranscript(start: number): NativeChatMessage[] {
  return [
    {
      id: 'ask-1',
      role: 'user',
      blocks: [{ type: 'text', text: 'Add a retry to the upload client.' }],
      timestamp: start,
      source: 'transcript'
    },
    {
      id: 'ask-2',
      role: 'assistant',
      blocks: [
        {
          type: 'tool-call',
          name: 'AskUserQuestion',
          callId: 'ask-call-1',
          input: {
            questions: [
              {
                question: 'How many times should a failed upload retry?',
                header: 'Retries',
                multiSelect: false,
                options: [
                  { label: 'Three', description: 'With exponential backoff' },
                  { label: 'Five', description: 'For flaky networks' }
                ]
              }
            ]
          }
        }
      ],
      timestamp: start + 1000,
      source: 'transcript'
    }
  ]
}
