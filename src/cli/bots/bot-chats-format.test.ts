import { describe, expect, it } from 'vitest'
import { formatBotChatRead } from './bot-chats-format'

describe('orca bot chats read as text', () => {
  it('prints control characters in room text as escapes, never as terminal commands', () => {
    const text = formatBotChatRead({
      bot: 'Ranger',
      room: 'Release',
      lines: [{ sequence: 3, at: 0, author: 'Docs\u001b]0;x\u0007', text: 'done\u001b[2J\nnext' }]
    })
    expect(text.split('\n')[1]).toBe('#3  Docs\\x1b]0;x\\x07: done\\x1b[2J next')
  })
})
