import { afterEach, expect, it, vi } from 'vitest'
import { makeBot } from '@/components/automations/automations-page-fixtures'
import { readHostBots, updateBot } from './bot-catalog'
import {
  botSettingSaveKey,
  markBotsListFailed,
  publishBots,
  readBotSettingSaves,
  subscribeToBotChanges
} from './bot-catalog-snapshot'

const write = vi.hoisted(() => Promise.withResolvers<never>())
vi.mock('./bot-hosts', () => ({ callBotRpc: () => write.promise }))
vi.mock('./bot-host-refresh', () => ({
  beginBotHostUpdate: () => async () => markBotsListFailed('local')
}))

afterEach(() => publishBots([]))

it('restores the saved limit after overlapping edits fail without a fresh list', async () => {
  const bot = makeBot({ hostId: 'local', botAsksInARow: 3 })
  publishBots([bot])
  const first = updateBot(bot, { botAsksInARow: 8 })
  const key = botSettingSaveKey(bot, 'botAsksInARow')
  expect(readBotSettingSaves().has(key)).toBe(true)
  const second = updateBot(readHostBots('local')[0], { botAsksInARow: null })
  expect(readHostBots('local')[0].botAsksInARow).toBe(8)
  write.reject(new Error('Offline'))
  await expect(second).rejects.toThrow('already being saved')
  await expect(first).rejects.toThrow('Offline')
  expect(readBotSettingSaves().has(key)).toBe(false)
  expect(readHostBots('local')[0].botAsksInARow).toBe(3)
})

it('releases the limit when a catalog listener throws before the write starts', async () => {
  const bot = makeBot()
  publishBots([bot])
  const key = botSettingSaveKey(bot, 'botAsksInARow')
  const failure = new Error('Listener failed')
  const unsubscribe = subscribeToBotChanges(() => {
    throw readBotSettingSaves().has(key) ? failure : new Error('Cleanup listener failed')
  })
  try {
    await expect(updateBot(bot, { botAsksInARow: 8 })).rejects.toBe(failure)
    expect(readBotSettingSaves().has(key)).toBe(false)
  } finally {
    unsubscribe()
  }
})
