import { expect, it, vi } from 'vitest'
import type { BotMoveStep } from '#shared/rpc-contract/bot-move-step'
import { botMovedWith } from '../../../bots/move/bot-moved-with'
import { BOT_MOVE_METHODS } from './bot-move'

const mocks = vi.hoisted(() => ({
  works: vi.fn(),
  workers: vi.fn(() => false),
  mail: vi.fn((_root: string) => false),
  chats: vi.fn(),
  changed: vi.fn(),
  held: vi.fn(),
  signIns: vi.fn()
}))
vi.mock('./bot-move-sign-ins', () => ({
  canKeepSignIns: () => true,
  signInKey: () => (mocks.signIns('key'), { key: 'k' }),
  sealSignIns: async () => (mocks.signIns('seal'), { sealed: '', isWhole: true }),
  keepSignIns: async () => (mocks.signIns('keep'), { kept: [], isWhole: true }),
  forgetSignIns: async () => void mocks.signIns('forget')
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
vi.mock('./chat-move-check', () => ({
  chatWork: async () => mocks.works(),
  hasRunningWorkers: async () => mocks.workers(),
  chatMoveMailCheck: (_db: unknown, root: string) => () => mocks.mail(root)
}))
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

const incoming = {
  ...move,
  installationId: move.targetInstallationId,
  targetInstallationId: installationId
}

function start({
  rows = {},
  account = 'ada'
}: { rows?: Record<string, unknown>; account?: string } = {}) {
  const done: string[] = []
  const departures = {
    lock: async () => void done.push('lock'),
    callOff: async () => {
      done.push('call-off')
      return 'here'
    },
    holds: () => true,
    open: async (): Promise<unknown> => null,
    hear: async () => 'gone',
    leftBehind: (): unknown => undefined
  }
  const arrivals = {
    settled: async () => false,
    take: async () => {
      throw new Error('bot_move_changed')
    }
  }
  const bots = [{ id: botId, name: 'Scout', agent: 'claude', folder: 'scout' }]
  const store = {
    getBots: () => bots,
    parts: { bots: { getBotOfferRow: (kind: string) => rows[kind] } }
  }
  const records = {
    list: () => bots,
    departures,
    arrivals,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: it reads only the two rows and the bots
    movedWith: (its: typeof move) => botMovedWith(store as never, account, its)
  }
  const ask = async (step: BotMoveStep) => {
    let answer: unknown
    const orchestration = { getOrchestrationDb: () => null }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a step reads only the bots' records
    const ctx = { runtime: { parts: { bots: { records }, orchestration } } } as never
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
  expect(done.splice(0)).toEqual(['lock', 'call-off'])
  mocks.works.mockReturnValue({ working: false, asks: false })
  // Nor may it leave a worker whose report would find no bot here.
  mocks.workers.mockReturnValueOnce(true)
  expect(await ask({ action: 'lock', move, label: 'Mac mini' })).toEqual({ reason: 'busy' })
  expect(done.splice(0)).toEqual(['lock', 'call-off'])
  expect(await ask({ action: 'lock', move, label: 'Mac mini' })).toEqual({ state: 'locked' })
  // The desktop that drives the move went away: nobody else would let the bot go again.
  const lost = mocks.held.mock.calls[0]?.[0]
  expect([mocks.held.mock.calls.length, done.pop()]).toEqual([1, 'lock'])
  lost()
  expect(done.pop()).toBe('call-off')
  // A message ended the lock while the bot was looked at.
  departures.holds = () => false
  expect(await ask({ action: 'lock', move, label: 'Mac mini' })).toEqual({ reason: 'busy' })
  // A message that ended the last try is still on its way back: the desktop waits and asks again.
  departures.lock = async () => {
    throw new Error('bot_move_busy')
  }
  expect(await ask({ action: 'lock', move, label: 'Mac mini' })).toEqual({ reason: 'busy' })
})

// A worker's report to a seat in a group: the seat stays, so nobody would read it any more.
it('does not leave while mail for one of its seats in groups is unread', async () => {
  const seat = 'bot-group-member-1b0f2f0e-58c5-4d0e-8f3b-7c1f6f8f2a01'
  mocks.chats.mockReturnValue([
    { root: 'one', records: [{ sessionId: 'one' }] },
    { root: seat, records: [{ sessionId: seat }] }
  ])
  mocks.works.mockReturnValue({ working: false, asks: false })
  mocks.mail.mockImplementation((root) => root === seat)
  const { ask, done } = start()
  expect(await ask({ action: 'lock', move, label: 'Mac mini' })).toEqual({ reason: 'mail' })
  expect(done.splice(0)).toEqual(['lock', 'call-off'])
  mocks.mail.mockReset().mockReturnValue(false)
  expect(await ask({ action: 'lock', move, label: 'Mac mini' })).toEqual({ state: 'locked' })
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

// Anybody who may ask for a step could else put sign-ins into a bot that never moved, or read those of one
// that went for another account or to another computer.
it('touches sign-ins only for the move that the bot came or went with', async () => {
  const gone = { move, state: 'gone', bot: { id: botId, folder: 'scout' } }
  const arrived = { move: incoming, state: 'arrived' }
  const ask = async (step: BotMoveStep, rows: Record<string, unknown>, account = 'ada') => {
    const { ask: asking, bots } = start({ rows, account })
    return [await asking(step), bots.length]
  }
  const key = { action: 'sign-in-key', move: incoming } as const
  const over = { action: 'hand-over', move, key: 'x' } as const
  const busy = [{ reason: 'busy' }, 1]
  expect(await ask(key, {})).toEqual(busy)
  expect(await ask(key, { botArrival: { ...arrived, state: 'arriving' } })).toEqual(busy)
  expect(await ask(key, { botArrival: arrived }, 'bob')).toEqual(busy)
  expect(await ask({ action: 'keep', move: incoming, sealed: '', part: 0, of: 1 }, {})).toEqual(
    busy
  )
  expect(await ask(over, { botDeparture: gone }, 'bob')).toEqual(busy)
  const other = { ...move, targetInstallationId: 'f2c1f2a4-3d3c-4c55-9a5e-0e5d7f2b9c10' }
  const elsewhere = { botDeparture: { ...gone, move: { ...move, account: 'bob' } } }
  expect(await ask({ ...over, move: other }, { botDeparture: { ...gone } })).toEqual(busy)
  expect(await ask({ action: 'forget', move, kept: ['tool:x'] }, elsewhere)).toEqual(busy)
  expect(mocks.signIns).not.toHaveBeenCalled()
  await ask(key, { botArrival: arrived })
  await ask(over, { botDeparture: gone })
  expect(mocks.signIns.mock.calls).toEqual([['key'], ['seal']])
})
