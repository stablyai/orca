import { beforeEach, expect, it, vi } from 'vitest'
import type { BotHandOver } from '#shared/bots/move/bot-move'
import type { BotMoveProgress, BotMoveRun } from '#shared/rpc-contract/bot-move-start'
import type { BotMoveStep, BotMoveStepReply } from '#shared/rpc-contract/bot-move-step'
import type { RpcContext } from '../core'
import { cancelBotMove, startBotMove } from './bot-move-driver'
import { endHandOver, handOverSignIns } from './bot-move-hand-over'
import { hideBotMove, watchBotMoves } from './bot-move-runs'

const mocks = vi.hoisted(() => ({
  there: vi.fn(),
  send: vi.fn(),
  locks: vi.fn((): { stopped?: string } => ({})),
  waits: vi.fn(async () => {}),
  /** Whether the other computer can't be reached now. */
  lost: vi.fn((): boolean => false),
  /** Whether what it asks there now is asked by an offer. */
  offered: false,
  copied: vi.fn(async () => {}),
  /** The streams that were kept open and are not closed. */
  streams: new Set<object>(),
  /** What an update of Orca waits for, and the paired computers. */
  holds: new Set<string>(),
  paired: ['mini', 'macbook']
}))
vi.mock('#shared/remote-runtime/host-store/runtime-environment-store', () => ({
  resolveEnvironment: async (_root: string, id: string) => {
    if (!mocks.paired.includes(id)) {
      throw new Error('not paired')
    }
    return { id }
  }
}))
vi.mock('node:timers/promises', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  setTimeout: async (_ms: number, _value: unknown, options?: { signal?: AbortSignal }) => {
    await mocks.waits()
    await new Promise((resolve) => setImmediate(resolve))
    options?.signal?.throwIfAborted()
  }
}))
vi.mock('../../environments/catalog/runtime-environment-registry-root', () => ({
  getRuntimeEnvironmentRegistryRoot: () => ''
}))
vi.mock('../../hosts/platform-probe/host-descriptor', () => ({
  loadOrCreateHostInstallationId: async () => 'here'
}))
vi.mock('../../../updater/lifecycle/chat-move-install-hold', () => ({
  holdChatMoveInstall: async (id: string, run: () => Promise<unknown>) => {
    mocks.holds.add(id)
    return run()
  },
  releaseChatMoveInstall: (id: string) => mocks.holds.delete(id)
}))
vi.mock('./chat-move-remote', () => ({
  withOwnerOffer: async (_id: string, _offer: object, run: () => Promise<unknown>) => {
    mocks.offered = true
    return run().finally(() => (mocks.offered = false))
  },
  readMove: async (
    _id: string,
    _method: string,
    step: BotMoveStep,
    _schema: unknown,
    _signal: AbortSignal,
    keepOpen?: (close: () => void) => void
  ) => {
    const reply = await mocks.there(step)
    const stream = {}
    if (keepOpen) {
      mocks.streams.add(stream)
      keepOpen(() => mocks.streams.delete(stream))
    }
    return reply
  },
  withRemoteHost: async (
    _id: string,
    _local: string,
    signal: AbortSignal,
    run: (remote: string, signal: AbortSignal) => Promise<unknown>
  ) => {
    const done = mocks.lost() ? null : await run('there', signal)
    return mocks.lost() ? { reason: 'offline' } : done
  }
}))
vi.mock('./chat-move-driver', () => ({
  moveBotChats: async (...args: unknown[]) => {
    await mocks.copied()
    const quiet = args.at(-1)
    try {
      await (typeof quiet === 'function' && quiet())
    } catch {
      // As the real one answers to what it doesn't know.
      return { stopped: 'invalid' }
    }
    return mocks.locks()
  }
}))
vi.mock('./chat-move-transfer', () => ({
  transferStep: async () => ({}),
  sendBotFolder: async (_local: unknown, sent: object) => mocks.send(sent)
}))

const params = {
  botId: 'c1b0a7de-6f0e-4d0c-9a53-0d9f5f0f4a11',
  from: null,
  to: 'mini',
  installationId: 'there',
  sourceLabel: 'MacBook',
  targetLabel: 'Mac mini'
}
/** What is still to hand over, as it is on disk. */
const left = new Map<string, BotHandOver>()
const handOvers = {
  all: () => [...left.values()],
  save: async (moveId: string, row?: BotHandOver) =>
    void (row ? left.set(moveId, row) : left.delete(moveId))
}
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked steps read only who asks
const ctx = {
  caller: { kind: 'desktop' },
  runtime: { parts: { bots: { records: { handOvers } } } }
} as unknown as RpcContext

/** The moves that every window shows. */
function shown(): BotMoveRun[] {
  let runs: BotMoveRun[] = []
  const once = new AbortController()
  void watchBotMoves((now) => (runs = now), once.signal)
  once.abort()
  return runs
}
const cancel = () => cancelBotMove(ctx, shown()[0].run)

/** The cloud's word on the move, what each computer was asked, and the copies that were sent. */
let cloud: 'open' | 'here' | 'gone'
let asked: string[]
let sent: { copy: number; since?: number }[]
let works: () => boolean
let paused: () => boolean
/** The new computer started again, and threw away what it had. */
let lost: boolean
let take: () => BotMoveStepReply
/** What the new computer says to the sign-ins. */
let keep: () => BotMoveStepReply
let accounts: { here: string | null; there: string | null }
beforeEach(() => {
  cloud = 'open'
  left.clear()
  keep = () => ({ kept: ['tool:notes'], isWhole: true })
  asked = []
  sent = []
  lost = false
  works = () => false
  paused = () => false
  mocks.lost.mockReset()
  accounts = { here: 'ada', there: 'ada' }
  take = () => {
    cloud = 'gone'
    return { answer: 'arrived' }
  }
  mocks.waits.mockReset()
  mocks.copied.mockClear()
  mocks.send.mockImplementation(async ({ copy, since }: { copy: number; since?: number }) => {
    sent.push({ copy, since })
    return { leftOut: [] }
  })
  mocks.there.mockImplementation(there)
})

const there = async (step: BotMoveStep): Promise<BotMoveStepReply> => {
  asked.push(step.action)
  switch (step.action) {
    case 'account':
      return { account: accounts.there }
    case 'take':
      return take()
    case 'arrive':
      return { answer: 'absent', copy: lost ? undefined : sent.at(-1)?.copy }
    case 'give-up':
      return { answer: cloud === 'gone' ? 'arrived' : 'cancelled' }
    case 'sign-in-key':
      return { key: 'for this move' }
    case 'keep':
      return keep()
    case 'hand-over':
    case 'forget':
    case 'programs':
    case 'tools':
    case 'look':
    case 'lock':
    case 'compare':
    case 'open':
    case 'hear':
    case 'call-off':
      throw new Error(`not asked there: ${step.action}`)
  }
}

const here = async (_ctx: RpcContext, step: BotMoveStep): Promise<BotMoveStepReply> => {
  asked.push(step.action)
  switch (step.action) {
    case 'account':
      return { account: accounts.here }
    case 'look':
      return {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only passed on
        bot: {} as never,
        sessionIds: ['one'],
        works: works(),
        asks: false,
        paused: paused()
      }
    case 'lock':
      return { state: 'locked' }
    case 'compare':
      return { changed: { files: [], records: [] } }
    case 'open':
      cloud = 'open'
      return { state: cloud }
    case 'call-off':
      cloud = cloud === 'gone' ? 'gone' : 'here'
      return { state: cloud }
    case 'hear':
      return { state: cloud }
    case 'hand-over':
      return cloud === 'gone' ? { sealed: '…', isWhole: true } : { state: cloud }
    case 'forget':
      return { kept: [], isWhole: true }
    case 'sign-in-key':
    case 'keep':
    case 'programs':
    case 'tools':
    case 'arrive':
    case 'take':
    case 'give-up':
      throw new Error(`not asked here: ${step.action}`)
  }
}
function move(said: BotMoveProgress[] = []) {
  const local = { step: here, chat: async () => ({ reason: 'invalid' as const }) }
  return startBotMove(ctx, params, (progress) => said.push(progress), local)
}

// A whole copy each time would keep a large bot from ever moving while people write to it.
it.each([false, true])(
  'begins again when a message ended the try, and sends what the new one lacks (all: %s)',
  async (isLost) => {
    const taken = take
    take = () => {
      // The old computer turned a message away, and the bot stays.
      cloud = 'here'
      take = taken
      lost = isLost
      return { refused: 'not_yet' }
    }
    const said: BotMoveProgress[] = []
    expect(await move(said)).toEqual({ result: 'moved', leftOut: [] })
    expect(sent).toEqual([
      { copy: 1, since: undefined },
      { copy: 2, since: 1 },
      { copy: 3, since: isLost ? undefined : 2 },
      { copy: 4, since: 3 }
    ])
    expect(said.at(-1)).toMatchObject({ tries: 2 })
  }
)

// Left there, the bot never moves because somebody wrote to it at the wrong moment.
it('begins again when a message came while its chats were being locked', async () => {
  mocks.locks.mockReturnValueOnce({ stopped: 'cancelled' })
  const said: BotMoveProgress[] = []
  expect(await move(said)).toEqual({ result: 'moved', leftOut: [] })
  expect(said.at(-1)).toMatchObject({ tries: 2 })
})

// Told as failed, a person would start it once more and find the bot nowhere.
it('says that the bot moved when only the answer to the last step was lost', async () => {
  const taken = take
  take = () => {
    taken()
    return { reason: 'offline' }
  }
  expect(await move()).toEqual({ result: 'moved', leftOut: [] })
})

// Said wrongly, its new owner looks for it where it is not.
it.each([
  ['gone', { result: 'moved' }],
  ['here', { result: 'stayed', reason: 'cancelled' }]
] as const)('ends at once as its offer does, when the cloud says: %s', async (word, result) => {
  let over = false
  mocks.there.mockImplementation(async (step: BotMoveStep) =>
    over ? { reason: 'cancelled' } : here(ctx, step)
  )
  // The answer to the last step is lost, and the old computer closes the offer.
  take = () => {
    cloud = word
    over = true
    return { reason: 'offline' }
  }
  const local = {
    step: (_ctx: RpcContext, step: BotMoveStep) => there(step),
    chat: async () => ({ reason: 'invalid' as const })
  }
  accounts.there = 'lea'
  const offer = { id: params.botId, orgId: 'org_acme', ownerId: 'ada', ownerName: 'Ada' }
  const given = { ...params, from: 'mini', to: null, offer }
  expect(await startBotMove(ctx, given, () => {}, local)).toMatchObject(result)
  expect(asked.filter((step) => step === 'give-up')).toHaveLength(word === 'gone' ? 1 : 2)
})

it('gives the bot away only on a comparison of the last seconds', async () => {
  let now = 1_000_000
  vi.spyOn(Date, 'now').mockImplementation(() => (now += 3_000))
  try {
    // The first is 6 seconds old by the time it is there.
    let slow = true
    const late = vi.fn(async (ctx: RpcContext, step: BotMoveStep) => {
      if (step.action === 'compare' && slow) {
        slow = false
        now += 6_000
      }
      return here(ctx, step)
    })
    const local = { step: late, chat: async () => ({ reason: 'invalid' as const }) }
    await startBotMove(ctx, params, () => {}, local)
    expect(asked.slice(asked.indexOf('open'), asked.indexOf('take'))).toEqual([
      'open',
      'compare',
      'compare'
    ])
  } finally {
    vi.restoreAllMocks()
  }
})

// Two at once would lock the bot for one and give it away for the other.
it('is called off while the bot works, and runs only once at a time', async () => {
  works = () => true
  const said: BotMoveProgress[] = []
  const moved = move(said)
  await vi.waitFor(() => expect(said.at(-1)).toMatchObject({ phase: 'works' }))
  expect(await move()).toEqual({ result: 'stayed', reason: 'busy' })
  // Only its own person stops it: no bot, worker or command line.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above
  cancelBotMove({ caller: { kind: 'local-cli' } } as unknown as RpcContext, shown()[0].run)
  // Nor does a window that still shows an earlier move of it.
  cancelBotMove(ctx, '0b7c3c55-5f43-4d3a-8f4e-6d1f6a0c9b21')
  const before = said.length
  await vi.waitFor(() => expect(said.length).toBeGreaterThan(before + 3))
  cancel()
  expect(await moved).toEqual({ result: 'stayed', reason: 'cancelled' })
  expect(asked.filter((step) => step === 'arrive')).toHaveLength(1)
  expect(asked).not.toContain('lock')
  expect(asked.at(-1)).toBe('give-up')
})

it.each([
  ['grace', { reason: 'account' }],
  [null, { reason: 'signed-out', detail: 'target' }]
])('sends nothing to a computer whose account is %s', async (account, why) => {
  accounts.there = account
  expect(await move()).toEqual({ result: 'stayed', ...why })
  expect([asked.toSorted(), sent]).toEqual([['account', 'account'], []])
})

// The bot would answer nobody for as long as the cloud says "not yet".
it('lets the bot go on after a minute, and begins again', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    mocks.waits.mockImplementation(async () => void vi.advanceTimersByTime(1_000))
    const taken = take
    take = () => (asked.includes('call-off') ? taken() : { refused: 'not_yet' })
    const said: BotMoveProgress[] = []
    expect(await move(said)).toEqual({ result: 'moved', leftOut: [] })
    expect(said.at(-1)).toMatchObject({ tries: 2 })
    expect(asked.slice(0, asked.indexOf('call-off')).filter((s) => s === 'take')).toHaveLength(60)
  } finally {
    vi.useRealTimers()
  }
})

// Told that it stayed, the person would start it again while it may be on the other computer.
it('says that nobody knows who has the bot, and asks until somebody does', async () => {
  let silent = 3
  // The new one can't reach the cloud either.
  mocks.there.mockImplementation(async (asks: BotMoveStep) =>
    asks.action === 'give-up' ? { answer: 'absent' } : there(asks)
  )
  const step = async (from: RpcContext, asks: BotMoveStep) => {
    if (asks.action === 'call-off' && silent-- > 0) {
      throw new Error('disk')
    }
    return here(from, asks)
  }
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(AbortSignal.abort())
  try {
    const said: BotMoveProgress[] = []
    const local = { step, chat: async () => ({ reason: 'invalid' as const }) }
    const moved = await startBotMove(ctx, params, (progress) => said.push(progress), local)
    expect(said.at(-1)).toMatchObject({ phase: 'unknown' })
    expect(moved).toEqual({ result: 'moved', leftOut: [] })
  } finally {
    timeout.mockRestore()
  }
})

// The old computer may be off for good, and the bot long at work on the new one.
it('hears from the new computer alone that the bot is there, and says what nobody compared', async () => {
  const step = async (from: RpcContext, asks: BotMoveStep) =>
    asks.action === 'call-off' ? { reason: 'offline' as const } : here(from, asks)
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(AbortSignal.abort())
  try {
    const local = { step, chat: async () => ({ reason: 'invalid' as const }) }
    const moved = await startBotMove(ctx, params, () => {}, local)
    expect(moved).toEqual({ result: 'moved', leftOut: [], left: null })
  } finally {
    timeout.mockRestore()
  }
  const [run] = shown()
  expect(run.progress).toMatchObject({ result: 'moved' })
  hideBotMove(run.run)
  expect(shown()).toEqual([])
})

// Asked without the offer, the old computer refuses, and the move stays undecided while only that one can tell.
it('hears by its offer how the move ended', async () => {
  const silent = { reason: 'offline' as const }
  mocks.there.mockImplementation(async (step: BotMoveStep) =>
    mocks.offered ? here(ctx, step) : silent
  )
  const step = async (_ctx: RpcContext, asks: BotMoveStep) =>
    asks.action === 'give-up' ? silent : there(asks)
  take = () => {
    cloud = 'gone'
    return silent
  }
  accounts.there = 'lea'
  const offer = { id: params.botId, orgId: 'org_acme', ownerId: 'ada', ownerName: 'Ada' }
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(AbortSignal.abort())
  try {
    const local = { step, chat: async () => ({ reason: 'invalid' as const }) }
    const given = { ...params, from: 'mini', to: null, offer }
    expect(await startBotMove(ctx, given, () => {}, local)).toMatchObject({ result: 'moved' })
  } finally {
    timeout.mockRestore()
  }
})

// Else the line of the move only goes away, and whoever said yes never learns why the bot didn't come.
it('keeps that the owner took the offer back, until it is put away', async () => {
  const over = { reason: 'cancelled' as const }
  mocks.there.mockImplementation(async () => over)
  accounts.there = 'lea'
  const offer = { id: params.botId, orgId: 'org_acme', ownerId: 'ada', ownerName: 'Ada' }
  const given = { ...params, from: 'mini', to: null, offer }
  const local = { step: async (_ctx: RpcContext, asks: BotMoveStep) => there(asks), chat: vi.fn() }
  const stayed = { result: 'stayed', reason: 'cancelled' }
  expect(await startBotMove(ctx, given, () => {}, local)).toEqual(stayed)
  expect(shown()).toMatchObject([{ offer, progress: stayed }])
  cancel()
  expect(shown()).toEqual([])
})

// What lies there of it would stay, and the person would read of a fault after their own Cancel.
it('gives up at the new computer once the old one still has the bot', async () => {
  let silent = 3
  take = () => ({ refused: 'not_yet' })
  const step = async (from: RpcContext, asks: BotMoveStep) => {
    if (asks.action === 'call-off' && silent-- > 0) {
      return { reason: 'offline' as const }
    }
    if (asks.action === 'hear') {
      cancel()
    }
    return here(from, asks)
  }
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(AbortSignal.abort())
  try {
    const local = { step, chat: async () => ({ reason: 'invalid' as const }) }
    const moved = await startBotMove(ctx, params, () => {}, local)
    expect(moved).toEqual({ result: 'stayed', reason: 'cancelled' })
  } finally {
    timeout.mockRestore()
  }
  expect(asked).toContain('give-up')
  expect(shown()).toEqual([])
})

// One for each second of waiting would use up all that a paired computer may have open.
it('keeps no stream open of a lock that it did not get', async () => {
  let busy = 3
  mocks.there.mockImplementation(async (step: BotMoveStep) => {
    const isBusy = step.action === 'lock' && busy-- > 0
    return isBusy ? { reason: 'busy' } : here(ctx, step)
  })
  let most = 0
  mocks.waits.mockImplementation(async () => void (most = Math.max(most, mocks.streams.size)))
  const local = {
    step: async (_ctx: RpcContext, step: BotMoveStep) => there(step),
    chat: async () => ({ reason: 'invalid' as const })
  }
  const back = { ...params, from: 'macbook', to: null }
  expect(await startBotMove(ctx, back, () => {}, local)).toEqual({ result: 'moved', leftOut: [] })
  expect([busy, most, mocks.streams.size]).toEqual([-1, 0, 0])
})

// Held for as long as the bot works, no update of Orca would ever come; taken for locked, a move that only
// has to wait for the connection would end.
it('holds nothing for a lock that it did not get, and waits for the old computer', async () => {
  const locks: string[] = []
  let away = 0
  mocks.lost.mockImplementation(() => away-- > 0)
  mocks.there.mockImplementation(async (step: BotMoveStep) => {
    if (step.action === 'call-off') {
      return here(ctx, step)
    }
    if (away > 0) {
      return { reason: 'offline' }
    }
    if (step.action === 'lock') {
      locks.push(step.move.moveId)
      if (locks.length === 1) {
        away = 3
        return { reason: 'busy' }
      }
    }
    return here(ctx, step)
  })
  const held: number[] = []
  mocks.waits.mockImplementation(async () => void held.push(mocks.holds.size))
  const local = {
    step: async (_ctx: RpcContext, step: BotMoveStep) => there(step),
    chat: async () => ({ reason: 'invalid' as const })
  }
  const back = { ...params, from: 'macbook', to: null }
  expect(await startBotMove(ctx, back, () => {}, local)).toEqual({ result: 'moved', leftOut: [] })
  expect([locks.length, new Set(held), mocks.holds.size]).toEqual([2, new Set([0]), 0])
  // Only the second try had something to call off.
  expect(asked.filter((each) => each === 'call-off')).toHaveLength(1)
})

// Else a bot and all it knows goes to a computer that nobody was asked about.
it('sends nothing to another computer that is behind the same pairing now', async () => {
  const other = { ...params, installationId: 'another' }
  const local = { step: here, chat: async () => ({ reason: 'invalid' as const }) }
  const moved = await startBotMove(ctx, other, () => {}, local)
  expect([moved, asked, sent]).toEqual([{ result: 'stayed', reason: 'wrong-host' }, [], []])
})

it('ends when the other computer is no longer paired', async () => {
  mocks.lost.mockReturnValue(true)
  mocks.paired = ['macbook']
  try {
    expect(await move()).toEqual({ result: 'stayed', reason: 'wrong-host' })
  } finally {
    mocks.paired = ['mini', 'macbook']
  }
})

// The bot would rest a minute at a time for ever, and nobody would hear of the full disk.
it('ends at once when the new computer can not take the bot', async () => {
  take = () => ({ reason: 'disk' })
  expect(await move()).toEqual({ result: 'stayed', reason: 'disk', detail: 'target' })
  expect(asked.filter((step) => step === 'take')).toHaveLength(1)
})

// The disk of either computer may not answer, and the bot would rest for as long.
it.each(['a minute', 'Cancel'])('lets the bot go after %s while a copy hangs', async (after) => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const send = mocks.send.getMockImplementation()!
    mocks.send.mockImplementation((copy) => {
      const hangs = asked.includes('lock') && !asked.includes('call-off')
      return hangs ? new Promise(() => {}) : send(copy)
    })
    const said: BotMoveProgress[] = []
    const moved = move(said)
    await vi.waitFor(() => expect(asked).toContain('lock'))
    await new Promise((resolve) => setImmediate(resolve))
    if (after === 'Cancel') {
      cancel()
      expect(await moved).toEqual({ result: 'stayed', reason: 'cancelled' })
      expect(asked).not.toContain('open')
    } else {
      vi.advanceTimersByTime(60_000)
      expect(await moved).toEqual({ result: 'moved', leftOut: [] })
      expect(said.at(-1)).toMatchObject({ tries: 2 })
      expect(asked.filter((step) => step === 'open')).toHaveLength(1)
    }
    expect(asked).toContain('call-off')
  } finally {
    vi.useRealTimers()
  }
})

// A laptop that is closed on the way home would end every move.
it('waits for the other computer, and for the cloud, and goes on by itself', async () => {
  let away = 3
  mocks.lost.mockImplementation(() => away-- > 0)
  const taken = take
  const open = vi.fn<() => BotMoveStepReply | undefined>(() => undefined)
  open.mockReturnValueOnce({ refused: 'bot_move_unreachable' })
  const step = async (from: RpcContext, asks: BotMoveStep) =>
    (asks.action === 'open' && open()) || here(from, asks)
  take = taken
  const said: BotMoveProgress[] = []
  const local = { step, chat: async () => ({ reason: 'invalid' as const }) }
  const moved = await startBotMove(ctx, params, (progress) => said.push(progress), local)
  expect(moved).toEqual({ result: 'moved', leftOut: [] })
  const phases = said.map((each) => 'phase' in each && each.phase)
  expect(phases.filter((each) => each === 'offline').length).toBeGreaterThan(0)
  expect(phases.lastIndexOf('offline')).toBeLessThan(phases.indexOf('cloud'))
  expect(said.at(-1)).toMatchObject({ tries: 2 })
})

it('waits for a paused bot with unread mail until it is resumed', async () => {
  let left = 4
  paused = () => left > 0
  mocks.locks.mockImplementation(() => (left-- > 0 ? { stopped: 'mail' } : {}))
  try {
    const said: BotMoveProgress[] = []
    expect(await move(said)).toEqual({ result: 'moved', leftOut: [] })
    expect(said.some((each) => 'phase' in each && each.phase === 'paused')).toBe(true)
  } finally {
    mocks.locks.mockImplementation(() => ({}))
  }
})

// Tried again for ever, it would never say what the person has to do.
it.each([
  [{ reason: 'absent', path: 'SOUL.md' }, 'absent', 'SOUL.md'],
  [{ reason: 'disk' }, 'disk', 'target'],
  [{ reason: 'disk', path: 'source' }, 'disk', 'source']
])('ends for what only the person can remove: %o', async (answer, reason, detail) => {
  mocks.send.mockImplementation(async () => answer)
  expect(await move()).toEqual({ result: 'stayed', reason, detail })
  expect(asked.filter((step) => step === 'arrive')).toHaveLength(1)
})

// Told that nobody knows, the person would look for the bot on both computers.
it('asks the old computer again when the connection was lost at the end', async () => {
  let lost = 2
  mocks.there.mockImplementation(async (step: BotMoveStep) =>
    step.action === 'call-off' && lost-- > 0 ? { reason: 'offline' } : here(ctx, step)
  )
  const local = {
    step: async (_ctx: RpcContext, step: BotMoveStep) => there(step),
    chat: async () => ({ reason: 'invalid' as const })
  }
  const back = { ...params, from: 'macbook', to: null }
  expect(await startBotMove(ctx, back, () => {}, local)).toEqual({ result: 'moved', leftOut: [] })
})

// It would lock the bot for a move that is over.
it('begins no step of a try that ended while its chats were being copied', async () => {
  const hung = Promise.withResolvers<void>()
  mocks.copied.mockImplementationOnce(() => hung.promise)
  const moved = move()
  await vi.waitFor(() => expect(mocks.copied).toHaveBeenCalled())
  cancel()
  expect(await moved).toEqual({ result: 'stayed', reason: 'cancelled' })
  const before = [...asked]
  hung.resolve()
  await new Promise((resolve) => setImmediate(resolve))
  expect(asked).toEqual(before)
  expect(asked).not.toContain('lock')
})

// Every chat's lock would fail, and the move would begin again for ever.
it('goes on without the window that began it', async () => {
  const closed = { ...ctx, signal: AbortSignal.abort(), connectionId: 'window' }
  const step = async (from: RpcContext, asks: BotMoveStep) => {
    expect([from.signal, from.connectionId]).toEqual([undefined, undefined])
    return here(from, asks)
  }
  const local = { step, chat: async () => ({ reason: 'invalid' as const }) }
  expect(await startBotMove(closed, params, () => {}, local)).toEqual({
    result: 'moved',
    leftOut: []
  })
})

const SIGN_INS = ['sign-in-key', 'hand-over', 'keep', 'forget']
const signIns = () => asked.filter((action) => SIGN_INS.includes(action))

// A renewal token works once: sent before the bot has gone, it would be used up for the computer that keeps it.
it('hands nothing over of a bot that stays', async () => {
  take = () => {
    cloud = 'here'
    cancel()
    return { refused: 'not_yet' }
  }
  expect(await move()).toEqual({ result: 'stayed', reason: 'cancelled' })
  expect([signIns(), left.size]).toEqual([[], 0])
})

// Forgotten too early they would be on neither computer.
it('forgets the sign-ins only once they are kept, and tries again until they are', async () => {
  let fails = 2
  keep = () => (fails-- > 0 ? { reason: 'offline' } : { kept: ['tool:notes'], isWhole: true })
  expect(await move()).toEqual({ result: 'moved', leftOut: [] })
  await vi.waitFor(() => expect(left.size).toBe(0))
  const one = ['sign-in-key', 'hand-over', 'keep']
  expect(signIns()).toEqual([...one, ...one, ...one, 'forget'])
})

// Each try makes a new key, so what the other one had sealed could not be opened any more.
it('runs one try at a time when a start and the end of a move both go on with it', async () => {
  const MOVE = {
    moveId: '5b0f2f0e-58c5-4d0e-8f3b-7c1f6f8f2a01',
    botId: 'c1b0a7de-6f0e-4d0c-9a53-0d9f5f0f4a11',
    installationId: 'a3726ef1-0613-47a4-831c-ce0764261a9e',
    targetInstallationId: 'bc7a8696-8465-4f75-b359-2ae9906c08d1',
    account: 'ada'
  }
  left.set(MOVE.moveId, { move: MOVE, from: null, to: 'env', at: Date.now() })
  cloud = 'gone'
  await Promise.all([
    handOverSignIns(ctx, here),
    endHandOver(ctx, MOVE.moveId, true, here),
    endHandOver(ctx, MOVE.moveId, true, here)
  ])
  expect(signIns()).toEqual(['sign-in-key', 'hand-over', 'keep', 'forget'])
})
