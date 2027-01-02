import { expect, it, vi } from 'vitest'
import type { BotMoveStep } from '#shared/rpc-contract/bot-move-step'
import { BOT_MOVE_METHODS } from './bot-move'

const mocks = vi.hoisted(() => ({
  works: vi.fn(),
  chats: vi.fn(),
  changed: vi.fn(),
  held: vi.fn()
}))
vi.mock('../../hosts/platform-probe/host-descriptor', () => ({
  loadOrCreateHostInstallationId: async () => 'a3726ef1-0613-47a4-831c-ce0764261a9e'
}))
vi.mock('#shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({ getPath: () => '' })
}))
vi.mock('../../../native-chat/chat-deletion/orca-chat-delete', () => ({
  readBotChats: async () => ({ host: {}, chats: mocks.chats() })
}))
vi.mock('./bot-move-copy', () => ({ changedInMovingBot: mocks.changed }))
vi.mock('./bot-move-driver', () => ({}))
vi.mock('./structured-sessions/subscriptions/structured-agent-session-status-stream', () => ({
  bindStructuredAgentSessionStream: (_ctx: unknown, _id: string, closed: () => void) =>
    mocks.held(closed)
}))
vi.mock('./chat-move-check', () => ({ chatWork: async () => mocks.works() }))
vi.mock('./chat-move', () => ({
  streamMove: async (
    _ctx: unknown,
    emit: (answer: unknown) => void,
    run: (signal: AbortSignal) => Promise<unknown>
  ) => emit(await run(new AbortController().signal))
}))

const botId = 'c1b0a7de-6f0e-4d0c-9a53-0d9f5f0f4a11'
const installationId = 'a3726ef1-0613-47a4-831c-ce0764261a9e'
const move = {
  moveId: '5b0f2f0e-58c5-4d0e-8f3b-7c1f6f8f2a01',
  botId,
  installationId,
  targetInstallationId: 'bc7a8696-8465-4f75-b359-2ae9906c08d1',
  account: 'ada'
}

function start() {
  const done: string[] = []
  const departures = {
    lock: async () => void done.push('lock'),
    callOff: async () => {
      done.push('call-off')
      return 'here'
    },
    open: async (): Promise<unknown> => null,
    leftBehind: (): unknown => undefined
  }
  const arrivals = {
    take: async () => {
      throw new Error('bot_move_changed')
    }
  }
  const bots = [{ id: botId, name: 'Scout', agent: 'claude', folder: 'scout' }]
  const records = { list: () => bots, departures, arrivals }
  const ask = async (step: BotMoveStep) => {
    let answer: unknown
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a step reads only the bots' records
    const ctx = { runtime: { parts: { bots: { records } } } } as never
    await BOT_MOVE_METHODS[0].handler(step, ctx, (said: unknown) => (answer = said))
    return answer
  }
  return { ask, done, departures, bots }
}

// A turn that starts just before the lock would go on here while its chat is copied.
it('lets a bot go again that began to work before it was locked', async () => {
  mocks.chats.mockReturnValue([{ records: [{ sessionId: 'one' }] }])
  mocks.works.mockReturnValue({ working: true, asks: false })
  const { ask, done, departures } = start()
  expect(await ask({ action: 'lock', move, label: 'Mac mini' })).toEqual({ reason: 'busy' })
  expect(done).toEqual(['lock', 'call-off'])
  mocks.works.mockReturnValue({ working: false, asks: false })
  expect(await ask({ action: 'lock', move, label: 'Mac mini' })).toEqual({ state: 'locked' })
  // The desktop that drives the move went away: nobody else would let the bot go again.
  const lost = mocks.held.mock.calls[0]?.[0]
  expect([mocks.held.mock.calls.length, done.pop()]).toEqual([1, 'lock'])
  lost()
  expect(done.pop()).toBe('call-off')
  // A message that ended the last try is still on its way back: the desktop waits and asks again.
  departures.lock = async () => {
    throw new Error('bot_move_busy')
  }
  expect(await ask({ action: 'lock', move, label: 'Mac mini' })).toEqual({ reason: 'busy' })
})

// A desktop that went away meanwhile never hears of the lock, and would not end it.
it('ends the lock when it cannot look at the bot any more', async () => {
  const { ask, done } = start()
  mocks.chats.mockImplementationOnce(() => {
    throw new Error('no chats')
  })
  await expect(ask({ action: 'lock', move, label: 'Mac mini' })).rejects.toThrow('no chats')
  expect(done).toEqual(['lock', 'call-off'])
})

// The last answer of a move that succeeds is the only one that the person reads.
it('says at the end what the new computer does not have', async () => {
  const { ask, departures } = start()
  const left = { files: ['SOUL.md'], records: [] }
  departures.callOff = async () => 'gone'
  departures.leftBehind = () => left
  expect(await ask({ action: 'call-off', move })).toEqual({ state: 'gone', left })
})

it('takes along each chat once, and none that a group or an earlier chat keeps', async () => {
  mocks.works.mockReturnValue({ working: false, asks: false })
  mocks.chats.mockReturnValue([
    {
      records: [
        { sessionId: 'old', conversationCommand: { replacementSessionId: 'new-one' } },
        { sessionId: 'new-one' }
      ]
    },
    { records: [{ sessionId: 'bot-group-member-one' }] }
  ])
  const { ask } = start()
  expect(await ask({ action: 'look', installationId, botId })).toMatchObject({
    bot: { name: 'Scout', agent: 'claude' },
    sessionIds: ['new-one'],
    works: false
  })
})

it('does nothing for another computer, and never takes a fault for an answer', async () => {
  const { ask, done, departures } = start()
  const other = {
    ...move,
    installationId: move.targetInstallationId,
    targetInstallationId: installationId
  }
  expect(await ask({ action: 'lock', move: other, label: 'Mac mini' })).toEqual({
    reason: 'wrong-host'
  })
  expect(await ask({ action: 'take', move })).toEqual({ reason: 'wrong-host' })
  expect(done).toEqual([])
  expect(await ask({ action: 'take', move: other })).toEqual({ refused: 'bot_move_changed' })
  expect(await ask({ action: 'open', move })).toEqual({ refused: 'bot_move_unreachable' })
  departures.open = async () => {
    throw Object.assign(new Error('no room'), { code: 'ENOSPC' })
  }
  expect(await ask({ action: 'open', move })).toEqual({ reason: 'disk' })
  departures.open = async () => {
    throw new Error('disk full')
  }
  await expect(ask({ action: 'open', move })).rejects.toThrow('disk full')
})
