import { beforeEach, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import type { RpcContext } from '../core'
import { BOT_ITEMS_OWNER_METHODS } from './bots-items-owner-methods'

vi.mock('../../../orca-profiles/profile-storage-paths', () => ({
  getProfileUserDataPath: () => '/profiles/a'
}))

const BOT = 'clear-bot'
const mark = BOT_ITEMS_OWNER_METHODS.find((method) => method.name === 'bots.items.owner.mark')!

let bot: Partial<Bot>
let writes: number
let latest: number

function context(teammate?: string): RpcContext {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mark method reads only these runtime ports.
  return {
    ...(teammate ? { callerScope: { kind: 'bot-share', botId: BOT, accountId: teammate } } : {}),
    runtime: {
      bots: {
        assertEnabled: () => {},
        list: () => [{ id: BOT, ...bot }],
        update: async (_id: string, edit: (current: Partial<Bot>) => Partial<Bot> | null) => {
          const patch = edit({ id: BOT, ...bot })
          if (patch) {
            writes += 1
            bot = { ...bot, ...patch }
          }
          return { id: BOT, ...bot }
        }
      },
      botItems: { store: () => ({ latestEventId: async () => latest }) }
    }
  } as unknown as RpcContext
}

beforeEach(() => {
  bot = { itemActivityMarks: {} }
  writes = 0
  latest = 900
})

it("clears every item through an event, forward only and never past the bot's newest", async () => {
  await expect(
    mark.handler({ botId: BOT, marks: {}, clearedThrough: 'e600' }, context())
  ).resolves.toMatchObject({ clearedThrough: 'e600' })
  expect(bot.itemsCleared).toBe(600)
  // An older clear from another device lowers nothing, and writes nothing.
  await mark.handler({ botId: BOT, marks: {}, clearedThrough: 'e500' }, context())
  expect(bot.itemsCleared).toBe(600)
  expect(writes).toBe(1)
  // Past the newest event: held at it, and the reply says so.
  await expect(
    mark.handler({ botId: BOT, marks: {}, clearedThrough: 'e5000' }, context())
  ).resolves.toMatchObject({ clearedThrough: 'e900' })
  expect(bot.itemsCleared).toBe(900)
})

it("keeps a teammate's clear their own", async () => {
  bot.itemsCleared = 100
  await mark.handler({ botId: BOT, marks: {}, clearedThrough: 'e700' }, context('acct-kim'))
  expect(bot.itemsClearedBy).toEqual({ 'acct-kim': 700 })
  expect(bot.itemsCleared).toBe(100)
})

it('refuses a clear that names no event', async () => {
  await expect(
    mark.handler({ botId: BOT, marks: {}, clearedThrough: 'soon' }, context())
  ).rejects.toThrow('clearedThrough takes an event id')
  expect(writes).toBe(0)
})
