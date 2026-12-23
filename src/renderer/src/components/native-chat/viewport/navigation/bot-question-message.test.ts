import { expect, it } from 'vitest'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { botQuestionMessage } from './bot-question-message'

it('finds only the originating note for the item and question event', () => {
  const note = (
    id: string,
    uid: string,
    questionId: string,
    by: 'bot' | 'other-chat'
  ): NativeChatMessage => ({
    id,
    role: 'system',
    source: 'transcript',
    timestamp: null,
    blocks: [],
    botItemNote: {
      noteId: id,
      by,
      entries: [
        {
          uid,
          number: 1,
          title: 'Item',
          status: 'needs_you',
          event: 'commented',
          text: 'Same words',
          question: { id: questionId, text: 'Same words' }
        }
      ]
    }
  })
  const messages = [
    note('other-chat', 'item-1', 'e1', 'other-chat'),
    note('other-item', 'item-2', 'e1', 'bot'),
    note('replaced', 'item-1', 'e2', 'bot'),
    note('correct-message', 'item-1', 'e1', 'bot')
  ]
  expect(botQuestionMessage(messages, 'item-1', 'e1')?.id).toBe('correct-message')
  expect(botQuestionMessage(messages.slice(0, 3), 'item-1', 'e1')).toBeUndefined()
})
