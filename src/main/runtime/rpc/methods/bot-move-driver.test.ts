import { beforeEach, expect, it, vi } from 'vitest'
import type { BotMoveProgress } from '#shared/rpc-contract/bot-move-start'
import type { BotMoveStep, BotMoveStepReply } from '#shared/rpc-contract/bot-move-step'
import type { RpcContext } from '../core'
import { cancelBotMove, startBotMove } from './bot-move-driver'

const mocks = vi.hoisted(() => ({
  there: vi.fn(),
  send: vi.fn(),
  locks: vi.fn((): { stopped?: string } => ({})),
  waits: vi.fn(async () => {})
}))
vi.mock('node:timers/promises', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  setTimeout: async (_ms: number, _value: unknown, { signal }: { signal: AbortSignal }) => {
    await mocks.waits()
    await new Promise((resolve) => setImmediate(resolve))
    signal.throwIfAborted()
  }
}))
vi.mock('../../environments/catalog/runtime-environment-registry-root', () => ({
  getRuntimeEnvironmentRegistryRoot: () => ''
}))
vi.mock('../../hosts/platform-probe/host-descriptor', () => ({
  loadOrCreateHostInstallationId: async () => 'here'
}))
vi.mock('../../../updater/lifecycle/chat-move-install-hold', () => ({
  holdChatMoveInstall: async (_id: string, run: () => Promise<unknown>) => run(),
  releaseChatMoveInstall: () => {}
}))
vi.mock('./chat-move-remote', () => ({
  readMove: async (_id: string, _method: string, step: BotMoveStep) => mocks.there(step),
  withRemoteHost: async (
    _id: string,
    _local: string,
    signal: AbortSignal,
    run: (remote: string, signal: AbortSignal) => Promise<unknown>
  ) => run('there', signal)
}))
vi.mock('./chat-move-driver', () => ({
  moveBotChats: async (...args: unknown[]) => {
    const quiet = args.at(-1)
    if (typeof quiet === 'function') {
      await quiet()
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
  sourceLabel: 'MacBook',
  targetLabel: 'Mac mini'
}
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked steps read only who asks
const ctx = { caller: { kind: 'desktop' } } as unknown as RpcContext

/** The cloud's word on the move, what each computer was asked, and the copies that were sent. */
let cloud: 'open' | 'here' | 'gone'
let asked: string[]
let sent: { copy: number; since?: number }[]
let works: () => boolean
/** The new computer started again, and threw away what it had. */
let lost: boolean
let take: () => BotMoveStepReply
beforeEach(() => {
  cloud = 'open'
  asked = []
  sent = []
  lost = false
  works = () => false
  take = () => {
    cloud = 'gone'
    return { answer: 'arrived' }
  }
  mocks.waits.mockReset()
  mocks.send.mockImplementation(async ({ copy, since }: { copy: number; since?: number }) => {
    sent.push({ copy, since })
    return { leftOut: [] }
  })
  mocks.there.mockImplementation(async (step: BotMoveStep) => {
    asked.push(step.action)
    return step.action === 'take'
      ? take()
      : step.action === 'arrive'
        ? { answer: 'absent', copy: lost ? undefined : sent.at(-1)?.copy }
        : { answer: 'cancelled' }
  })
})

const here = async (_ctx: RpcContext, step: BotMoveStep): Promise<BotMoveStepReply> => {
  asked.push(step.action)
  switch (step.action) {
    case 'look':
      return {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only passed on
        bot: {} as never,
        sessionIds: ['one'],
        works: works(),
        asks: false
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
    default:
      return { state: cloud }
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
  cancelBotMove(params.botId)
  expect(await moved).toEqual({ result: 'stayed', reason: 'cancelled' })
  expect(asked.filter((step) => step === 'arrive')).toHaveLength(1)
  expect(asked).not.toContain('lock')
  expect(asked.at(-1)).toBe('give-up')
})
