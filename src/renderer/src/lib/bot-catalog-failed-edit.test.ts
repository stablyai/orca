import { expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import { makeBot } from '@/components/automations/automations-page-fixtures'
import { readHostBots, updateBot } from './bot-catalog'
import { publishBots, setBotHostListing } from './bot-catalog-snapshot'

const replies = vi.hoisted((): PromiseWithResolvers<{ bot: Bot }>[] => [])
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  callRuntimeRpc: (_target: unknown, method: string) => {
    if (method !== 'bots.update') {
      return Promise.reject(new Error('away'))
    }
    const reply = Promise.withResolvers<{ bot: Bot }>()
    replies.push(reply)
    return reply.promise
  }
}))

it('lists a connector and its person again when their removal never reached the computer', async () => {
  const hostId = 'runtime:studio'
  const omar = { id: '7', source: 'github', name: 'omar' }
  const bot: Bot = { ...makeBot(), github: {}, members: [omar] }
  setBotHostListing({ hosts: [{ hostId, state: 'live' }], updateNeeded: [] })
  publishBots([bot], undefined, hostId)
  const shown = (): Bot => readHostBots(hostId)[0]!

  const removed = updateBot({ hostId, id: bot.id }, { github: null })
  const renamed = updateBot({ hostId, id: bot.id }, { name: 'Renamed' })
  expect(shown()).toMatchObject({ name: 'Renamed', github: null, members: [] })

  replies[0]!.reject(new Error('timed out'))
  await expect(removed).rejects.toThrow('timed out')
  replies[1]!.resolve({ bot: { ...bot, name: 'Renamed' } })
  await renamed
  expect(shown()).toMatchObject({ name: 'Renamed', github: {}, members: [omar] })
})
