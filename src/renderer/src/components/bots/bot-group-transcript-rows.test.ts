import { describe, expect, it, vi } from 'vitest'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import { BotGroupTranscriptRows } from './bot-group-transcript-rows'

const message = (id: string, text: string): NativeChatMessage => ({
  id,
  role: 'assistant',
  blocks: [{ type: 'text', text }],
  timestamp: null,
  source: 'transcript'
})
const sage = { botId: 'bot-sage', botName: 'Sage' }

describe('BotGroupTranscriptRows', () => {
  it('announces a change when a message is drawn or goes away, not as its words grow', () => {
    const rows = new BotGroupTranscriptRows()
    const listener = vi.fn()
    rows.subscribe(listener)
    const remove = rows.add('turn-1')
    rows.update('turn-1', [message('m1', 'Hel')], sage)
    expect(listener).toHaveBeenCalledTimes(1)
    rows.update('turn-1', [message('m1', 'Hello')], sage)
    expect(listener).toHaveBeenCalledTimes(1)
    expect(rows.messageCopyText('m1')).toBe('Hello')
    rows.update('turn-1', [message('m1', 'Hello'), message('m2', 'Done')], sage)
    expect(listener).toHaveBeenCalledTimes(2)
    remove()
    expect(listener).toHaveBeenCalledTimes(3)
    expect(rows.messageCopyText('m1')).toBeNull()
  })

  it('names the member who wrote a message', () => {
    const rows = new BotGroupTranscriptRows()
    rows.add('turn-1')
    rows.update('turn-1', [message('m1', 'Hi')], sage)
    rows.add('room')
    rows.update('room', [{ ...message('m2', 'Owner post'), role: 'user' }], null)
    expect(rows.messageReplyBot('m1')).toEqual(sage)
    expect(rows.messageReplyBot('m2')).toBeNull()
    expect(rows.messageReplyBot('missing')).toBeNull()
  })
})
