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
  [
    'no more than 500 letters',
    '[a]: https://example.com/a\n'.repeat(90),
    [],
    expect.toSatisfy((words: string) => words.length === 500)
  ],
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
  expect(continuedRequest(rootOf(post), post).serves.text).toEqual(quoted)
})
