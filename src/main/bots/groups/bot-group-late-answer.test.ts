import { expect, it } from 'vitest'
import type { BotGroupMessage } from '#shared/bots/groups/bot-group'
import { continuedRequest } from './bot-group-late-answer'
import { rootOf } from './bot-group-mail-root'

it.each([
  [
    'its words on one line',
    '@juno Compare:\n\n1. price\n2. `taste`',
    [],
    '@juno Compare: price taste'
  ],
  ['its picture', '[Image #1]', ['menu.png'], 'menu.png'],
  ['nothing when it has none', ' ', [], undefined]
])('quotes a post of a person by %s', (_, text, images, quoted) => {
  const post: BotGroupMessage = {
    id: 'ask',
    groupId: 'room',
    sequence: 1,
    author: { kind: 'owner' },
    createdAt: 1,
    text,
    images: images.map((name) => ({ name, path: name, bytes: 1 })),
    turns: []
  }
  expect(continuedRequest(rootOf(post), post).serves.text).toBe(quoted)
})
