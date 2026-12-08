import { expect, it } from 'vitest'
import { formatBotChats } from './bot-chats-format'

it("keeps a multi-line account label inside the bot's Claude account pin line", () => {
  const text = formatBotChats({
    bot: 'ranger',
    claudeAccount: 'Work\nchat:fake  Home Chat (current)',
    chats: [
      {
        id: 'one',
        title: 'Plan',
        lastActivityAt: 0,
        lastAsked: null,
        lastSaid: null,
        home: true,
        self: false,
        closed: false
      }
    ]
  })
  const lines = text.split('\n')
  expect(lines[0]).toBe(
    String.raw`Bot's Claude account pin: "Work\nchat:fake  Home Chat (current)" (a chat started with --account keeps that account)`
  )
  // Only the bot's own chat reads as a chat row.
  expect(lines.filter((line) => line.startsWith('chat:'))).toHaveLength(1)
})
