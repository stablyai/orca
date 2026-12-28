import { expect, it } from 'vitest'
import type { BotGroupMessage } from '#shared/bots/groups/bot-group'
import { botGroupPeerLine } from '#shared/bots/groups/bot-group-peer-line'
import { continuedRequest } from './bot-group-late-answer'
import { rootOf } from './bot-group-mail-root'

it.each([
  [
    'its words on one line',
    '@juno Compare:\n\n1. price\n2. `taste`',
    [],
    '@juno Compare: price taste'
  ],
  ['its otherwise empty quote', '&nbsp; <!-- private -->', [], '&nbsp;'],
  ['its picture', '[Image #1]', ['menu.png'], 'menu.png'],
  ['no more than 500 letters', 'a'.repeat(900), [], 'a'.repeat(500)],
  ['no part of a sign', `${'a'.repeat(498)}👨‍👩‍👧‍👦`, [], 'a'.repeat(498)],
  ['nothing when it has none', ' ', [], undefined],
  ['nothing when none of it shows', `<!-- ${'note '.repeat(900)} -->`, [], undefined]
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
  const automation = {
    id: 'digest',
    name: 'Digest',
    enabled: true,
    nextRunAt: 1,
    updatedAt: 1,
    dtstart: 1,
    rrule: 'FREQ=DAILY',
    workspaceId: null
  }
  const automationRun = {
    runId: 'run',
    trigger: 'manual' as const,
    instructionsLength: 1,
    automation
  }
  const request = continuedRequest(rootOf(post), { ...post, automationRun })
  expect(request.serves.text).toBeUndefined()
  // No client says over this first answer that its member followed up.
  const juno = { kind: 'bot' as const, id: 'juno', name: 'Juno' }
  expect(botGroupPeerLine({ ...post, ...request, author: juno })).toBeNull()
})
