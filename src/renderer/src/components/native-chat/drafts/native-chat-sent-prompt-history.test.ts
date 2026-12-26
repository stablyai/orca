import { describe, expect, it } from 'vitest'
import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import { nativeChatSentPrompts } from './native-chat-sent-prompt-history'

function userMessage(
  id: string,
  text: string,
  extra: Partial<NativeChatMessage> = {}
): NativeChatMessage {
  return {
    id,
    role: 'user',
    source: 'transcript',
    timestamp: null,
    blocks: [{ type: 'text', text }],
    ...extra
  }
}

describe('nativeChatSentPrompts', () => {
  it('recalls what the owner wrote, not the turns Orca wrote', () => {
    const messages = [
      userMessage('1', 'Orca: you were just created.', { orcaNotice: 'bot-created' }),
      userMessage('2', 'Card answered.', { orcaNotice: 'card-answer' }),
      userMessage('3', 'Orca: take over this workspace.', {
        orcaNotice: 'took-over',
        tookOver: { workspace: 'parser' }
      }),
      // The projection replaces a took-over turn's text with the owner's goal.
      userMessage('4', 'Fix the parser.', {
        orcaNotice: 'took-over',
        tookOver: { workspace: 'parser', goal: 'Fix the parser.' }
      }),
      userMessage('5', 'hi')
    ]
    expect(nativeChatSentPrompts({ messages }).map((sent) => sent.prompt)).toEqual([
      'Fix the parser.',
      'hi'
    ])
  })
})
