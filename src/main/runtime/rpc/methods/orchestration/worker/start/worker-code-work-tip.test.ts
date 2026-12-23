import { beforeEach, describe, expect, it, vi } from 'vitest'
import { BotItemError } from '../../../../../../bots/bot-item-error'
import { BotWorkStore } from '../../../../../../bots/bot-work-store'
import type { BotActingTurn } from '../../../../../../bots/bot-request-asker'
import { applyBotUpdates } from '../../../../../../../shared/rpc-contract/bots-params'
import { BotSchema, type Bot } from '../../../../../../../shared/bot-types'
import { makeTestBot } from '../../../../../../../shared/bots/bot.test-fixture'
import type { BotEdit } from '../../../../../../bots/bot-controller-store'
import { withWorkerStartNext } from '../../receipt-next'
import { prepareCodeWorkTip } from './worker-code-work-tip'

const TIP =
  'Tell your owner once: another agent does this in the background, and they can ask you to make code changes yourself.'
const OWNER: Partial<BotActingTurn> = { askers: [{ kind: 'owner' }] }

let bot: Bot
let work: BotWorkStore
let turn: Partial<BotActingTurn>

vi.mock('../../../bots-items-caller', () => ({
  itemsWriter: (sessionId: string) => {
    if (sessionId !== 'own-chat') {
      throw new BotItemError('invalid_argument', 'not a bot chat')
    }
    return { bot }
  }
}))
vi.mock('../../messaging/bot-turn-read', () => ({ readBotTurn: async () => ({ turn }) }))

async function start(
  receipt: Record<string, unknown> = { state: 'ready' },
  sessionId = 'own-chat'
): Promise<string> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the tip reads only these members.
  const ctx = {
    orchestrationCaller: { sessionId },
    runtime: {
      getOrchestrationDb: () => ({}),
      botWork: { hasStarted: async (id: string) => work.hasAny(id) },
      bots: {
        update: async (_id: string, edit: Extract<BotEdit, (saved: Bot) => unknown>) => {
          const updates = edit(bot)
          // Through the schema, as a restart reads it back.
          bot = updates ? BotSchema.parse(applyBotUpdates(bot, updates)) : bot
        }
      }
    }
  } as unknown as Parameters<typeof prepareCodeWorkTip>[0]
  const withTip = await prepareCodeWorkTip(ctx)
  if (sessionId === 'own-chat') {
    recordWork(`dispatch-${Math.random()}`)
  }
  return JSON.stringify(await withTip(withWorkerStartNext(receipt)))
}

function recordWork(dispatchId: string) {
  work.makeCurrent({
    botId: bot.id,
    address: { source: 'chat', externalId: 'own-chat' },
    taskId: 'task',
    dispatchId,
    host: 'local'
  })
}

describe('the one-time code work tip', () => {
  beforeEach(() => {
    bot = makeTestBot({ id: 'bot-1' })
    work = BotWorkStore.open(':memory:')
    turn = OWNER
    return () => work.dispose()
  })

  it('shows once, also when two starts run at the same time', async () => {
    const both = await Promise.all([start(), start()])
    expect(both.filter((receipt) => receipt.includes(TIP))).toHaveLength(1)
    expect(await start()).not.toContain(TIP)
  })

  it('never shows for a bot whose work record holds an earlier start, closed ones too', async () => {
    recordWork('earlier')
    const [row] = work.liveRows(bot.id)
    work.close(row!, 'stopped')
    expect(await start()).not.toContain(TIP)
    work.pruneClosed(Date.now() + 1, 0)
    expect(await start()).not.toContain(TIP)
  })

  it("waits through a failed start, someone else's request and an automation run", async () => {
    expect(await start({ state: 'failed' })).not.toContain(TIP)
    turn = { askers: [{ kind: 'unknown' }] }
    expect(await start()).not.toContain(TIP)
    turn = { ...OWNER, automationRun: true }
    expect(await start()).not.toContain(TIP)
    turn = OWNER
    expect(await start({ state: 'ready' }, 'a-worker')).not.toContain(TIP)
    expect(await start()).toContain(TIP)
  })
})
