import { expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({ AppState: { currentState: 'active' }, Platform: { OS: 'ios' } }))

import type { ShortcutSend } from './pending-shortcut-sends'
import {
  setHostDocumentSession,
  workspaceOnScreen
} from '../notifications/delivery-policy/notification-viewing-policy'
import { createShortcutHomeOpens, shortcutScreenOf } from './shortcut-home-opens'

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

const ADA_HOME = { hostId: 'mac', worktreeId: 'folder:folder-ada' }
const BEA_HOME = { hostId: 'mac', worktreeId: 'folder:folder-bea' }

/** Records each Home opened, with the computer's answer to it left to the test. */
function phone() {
  const opens: { id: string; current: () => boolean; answer: (chat: boolean) => void }[] = []
  const screen: { workspace: ReturnType<typeof workspaceOnScreen> } = { workspace: ADA_HOME }
  const homes = createShortcutHomeOpens({
    open: ({ id }, current, answer) => void opens.push({ id, current, answer }),
    onScreen: () => screen.workspace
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
  homes.finished(FIRST_TRIED, 'delivered')
  expect(opens.map(({ id }) => id)).toEqual(['first', 'first'])
  expect(opens[1].current()).toBe(true)
  opens[1].answer(false)
  homes.finished(FIRST_TRIED, 'delivered')
  homes.open(FIRST_TRIED)
  expect(opens).toHaveLength(2)
})

it('should open Home once more when it shows no chat after the message was delivered', () => {
  const { homes, opens } = phone()
  homes.open(FIRST)
  homes.finished(FIRST, 'delivered')
  expect(opens).toHaveLength(1)
  opens[0].answer(false)
  opens[1].answer(false)
  expect(opens).toHaveLength(2)
})

it('should leave the screen alone when Home showed the chat, or the user or a newer send moved on', () => {
  const shown = phone()
  shown.homes.open(FIRST)
  shown.opens[0].answer(true)
  shown.homes.finished(FIRST, 'delivered')
  expect(shown.opens).toHaveLength(1)

  const left = phone()
  left.homes.open(FIRST)
  left.opens[0].answer(false)
  left.screen.workspace = null
  left.homes.finished(FIRST, 'delivered')
  expect(left.opens).toHaveLength(1)

  const newer = phone()
  newer.homes.open(FIRST)
  newer.opens[0].answer(false)
  newer.homes.open(send('second', 2))
  newer.homes.finished(FIRST, 'delivered')
  expect(newer.opens.map(({ id }) => id)).toEqual(['first', 'second'])
  expect(newer.opens[0].current()).toBe(false)
})

it('should leave another chat on the same computer alone when the message is delivered', () => {
  const { homes, opens, screen } = phone()
  homes.open(FIRST)
  opens[0].answer(false)
  screen.workspace = BEA_HOME
  homes.finished(FIRST, 'delivered')
  expect(opens).toHaveLength(1)
})

it('should open Home once more for the next message when the first was taken back', () => {
  const { homes, opens, screen } = phone()
  const second = send('second', 2)
  homes.open(FIRST)
  opens[0].answer(false)
  homes.waiting([FIRST_TRIED, second])
  homes.finished(FIRST_TRIED, 'withdrawn')
  homes.open(second)
  expect(opens).toHaveLength(1)
  homes.finished(second, 'delivered')
  expect(opens).toHaveLength(2)
  expect(opens[1].current()).toBe(true)
  screen.workspace = BEA_HOME
  expect(opens[1].current()).toBe(false)
  screen.workspace = ADA_HOME
  opens[1].answer(false)
  homes.finished(send('third', 3), 'delivered')
  expect(opens).toHaveLength(2)
})

it('should leave the same workspace on another server alone when the message is delivered', () => {
  const { homes, opens, screen } = phone()
  homes.open(FIRST)
  opens[0].answer(false)
  screen.workspace = { ...ADA_HOME, executionHost: 'runtime:server' }
  homes.finished(FIRST, 'delivered')
  expect(opens).toHaveLength(1)
})

it('should not bring the user back when they left while the second open was answered', () => {
  const { homes, opens, screen } = phone()
  screen.workspace = null
  homes.open(FIRST)
  expect(opens[0].current()).toBe(true)
  screen.workspace = ADA_HOME
  opens[0].answer(false)
  homes.finished(FIRST, 'delivered')
  expect(opens[1].current()).toBe(true)
  screen.workspace = BEA_HOME
  expect(opens[1].current()).toBe(false)
  screen.workspace = null
  expect(opens[1].current()).toBe(false)
})

it.each([['rejected'], ['maybe-sent']] as const)(
  'should open Home once more when the chat shows what became of a %s message',
  (outcome) => {
    const { homes, opens } = phone()
    homes.open(FIRST)
    opens[0].answer(false)
    homes.finished(FIRST, outcome)
    expect(opens).toHaveLength(2)
  }
)

it('should read the workspace a computer’s page shows when the route names only the computer', () => {
  const host = { hostId: 'mac' }
  const opening = '/h/mac/session/folder%3Afolder-ada?name=Ada&executionHost=runtime%3Aserver'
  expect(workspaceOnScreen('/h/mac', host)).toBeNull()
  expect(workspaceOnScreen('/h/mac', { ...host, open: opening })).toEqual({
    ...ADA_HOME,
    executionHost: 'runtime:server'
  })
  setHostDocumentSession('mac', { worktreeId: 'folder:folder-bea' })
  expect(workspaceOnScreen('/h/mac', host)).toEqual(BEA_HOME)
  expect(workspaceOnScreen('/settings', host)).toBeNull()
  expect(workspaceOnScreen('/h/mac/session/x', { ...host, worktreeId: 'x' })).toEqual({
    hostId: 'mac',
    worktreeId: 'x'
  })
})

it('should not take a session reached through a relay alias as Home when the route names a peer', () => {
  const route = '/h/mac/session/folder%3Afolder-ada'
  const params = { ...ADA_HOME, executionHost: 'local' }
  expect(shortcutScreenOf(route, params)).toEqual(params)
  expect(shortcutScreenOf(route, { ...params, expectedPeerFingerprint: 'peer' })).toBeNull()
  expect(shortcutScreenOf(route, { ...params, expectedPeerFingerprint: ['', 'peer'] })).toBeNull()
})

it('should wait for Home to come up before opening it again, when the message got there first', () => {
  const { homes, opens, screen } = phone()
  screen.workspace = null
  homes.open(FIRST)
  homes.finished(FIRST, 'delivered')
  // Home is asked for here, but the app shows it a moment later.
  opens[0].answer(false)
  expect(opens).toHaveLength(1)
  screen.workspace = ADA_HOME
  homes.screenChanged()
  expect(opens).toHaveLength(2)
  homes.screenChanged()
  expect(opens).toHaveLength(2)
})

it('should not open Home again when the user comes back to it after leaving', () => {
  const { homes, opens, screen } = phone()
  homes.open(FIRST)
  opens[0].answer(false)
  screen.workspace = null
  homes.screenChanged()
  homes.finished(FIRST, 'delivered')
  screen.workspace = ADA_HOME
  homes.screenChanged()
  expect(opens).toHaveLength(1)
})
