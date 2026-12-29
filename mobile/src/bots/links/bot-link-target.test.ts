import { expect, it } from 'vitest'
import { parseBotLinkTarget } from './bot-link-target'

// The phone can't check the item's uid or computer yet; by number it could open another item.
it('never opens a link pinned to one item on one computer by its number', () => {
  const pin =
    '&itemUid=29b3f43a-38a7-41d3-95ac-adac5e7bb227&host=q7Yk3o0c1mJwq2bqS8m1cVxQd0R4nF5tH6uI7oP8aZk'
  expect(parseBotLinkTarget(`orca://bot/owner-bot?botItem=219${pin}`)).toBeNull()
  expect(parseBotLinkTarget('orca://bot/owner-bot?botItem=219')).toEqual({
    kind: 'bot',
    botId: 'owner-bot',
    botItem: 219
  })
})
