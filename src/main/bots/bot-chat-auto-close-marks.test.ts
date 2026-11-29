import { describe, expect, it } from 'vitest'
import { BOT_CHAT_MARK_AGE_MS, BotChatAutoCloseMarks } from './bot-chat-auto-close-marks'

function marksAt(clock: { now: number }, file: { text: string | null } = { text: null }) {
  return new BotChatAutoCloseMarks(
    {
      read: async () => file.text,
      write: async (text) => {
        file.text = text
      }
    },
    () => clock.now
  )
}

describe('BotChatAutoCloseMarks', () => {
  it('keeps every live keep however many chats are kept, and drops only marks a month untouched', async () => {
    const clock = { now: 1_000 }
    const file: { text: string | null } = { text: null }
    const marks = marksAt(clock, file)
    await marks.ready()
    for (let chat = 0; chat < 600; chat++) {
      await marks.setKept(`bot\u0000chat-${chat}`, 'stamp')
    }
    expect(marks.keptStamp('bot\u0000chat-0')).toBe('stamp')

    clock.now += BOT_CHAT_MARK_AGE_MS
    await marks.setKept('bot\u0000chat-new', 'stamp')
    expect(marks.keptStamp('bot\u0000chat-0')).toBeNull()
    expect(marks.keptStamp('bot\u0000chat-new')).toBe('stamp')
  })

  it('reads a reply as seen only when a window showed the chat at or after it ended', async () => {
    const marks = marksAt({ now: 0 })
    await marks.ready()
    expect(marks.replySeen('k')).toBe('unknown')
    await marks.shown('k', 10)
    expect(marks.replySeen('k')).toBe('seen')
    await marks.replyEnded('k', 20)
    expect(marks.replySeen('k')).toBe('unread')
    await marks.shown('k', 20)
    expect(marks.replySeen('k')).toBe('seen')
  })
})
