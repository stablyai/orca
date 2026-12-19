import { expect, it } from 'vitest'
import type { ShortcutSend } from './pending-shortcut-sends'
import { createShortcutHomeOpens } from './shortcut-home-opens'

function send(id: string, createdAt: number): ShortcutSend {
  return {
    id,
    bot: {
      id: 'ada',
      pairedHostId: 'mac',
      executionHostId: 'local',
      botId: 'ada',
      name: 'Ada',
      computerName: 'Test Mac',
      folderWorkspaceId: 'folder-ada',
      initial: 'A'
    },
    text: 'hello',
    createdAt
  }
}

/** Records each Home opened, with the computer's answer to it left to the test. */
function phone() {
  const opens: { id: string; current: () => boolean; answer: (chat: boolean) => void }[] = []
  const screen = { on: true }
  const homes = createShortcutHomeOpens({
    open: ({ id }, current, answer) => void opens.push({ id, current, answer }),
    onScreen: () => screen.on
  })
  return { homes, opens, screen }
}

const FIRST = send('first', 1)
// A try later than the one that opened Home has a newer copy of the send.
const FIRST_TRIED = { ...FIRST, triedSessionId: 'home-ada' }

it('should open Home once more when the message is delivered after Home showed no chat', () => {
  const { homes, opens } = phone()
  homes.open(FIRST)
  opens[0].answer(false)
  expect(opens).toHaveLength(1)
  homes.delivered(FIRST_TRIED)
  expect(opens.map(({ id }) => id)).toEqual(['first', 'first'])
  expect(opens[1].current()).toBe(true)
  opens[1].answer(false)
  homes.delivered(FIRST_TRIED)
  homes.open(FIRST_TRIED)
  expect(opens).toHaveLength(2)
})

it('should open Home once more when it shows no chat after the message was delivered', () => {
  const { homes, opens } = phone()
  homes.open(FIRST)
  homes.delivered(FIRST)
  expect(opens).toHaveLength(1)
  opens[0].answer(false)
  opens[1].answer(false)
  expect(opens).toHaveLength(2)
})

it('should leave the screen alone when Home showed the chat, or the user or a newer send moved on', () => {
  const shown = phone()
  shown.homes.open(FIRST)
  shown.opens[0].answer(true)
  shown.homes.delivered(FIRST)
  expect(shown.opens).toHaveLength(1)

  const left = phone()
  left.homes.open(FIRST)
  left.opens[0].answer(false)
  left.screen.on = false
  left.homes.delivered(FIRST)
  expect(left.opens).toHaveLength(1)

  const newer = phone()
  newer.homes.open(FIRST)
  newer.opens[0].answer(false)
  newer.homes.open(send('second', 2))
  newer.homes.delivered(FIRST)
  expect(newer.opens.map(({ id }) => id)).toEqual(['first', 'second'])
  expect(newer.opens[0].current()).toBe(false)
})
