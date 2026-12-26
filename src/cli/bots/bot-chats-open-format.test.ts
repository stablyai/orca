import { expect, it } from 'vitest'
import { formatBotChatOpen } from './bot-chats-format'

const OPENED = { bot: 'Scout', chatId: 'chat-1', title: 'Release', focused: true }

it.each([
  [{ opensRoom: true }, 'Asked Orca to open the group room where "Release" is read.'],
  [{}, 'Opened and focused "Release" in Scout\'s tabs.'],
  [{ focused: false }, 'Opened "Release" in Scout\'s tabs.']
])('says what opening a chat did (%o)', (over, text) => {
  expect(formatBotChatOpen({ ...OPENED, ...over })).toBe(text)
})
