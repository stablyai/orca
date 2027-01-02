import { beforeEach, expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import type { BotShare } from '#shared/bots/sharing/bot-team-shares'
import { makeBot } from '@/components/automations/automations-page-fixtures'
import { removeBotTeamShare } from '@/components/bots/team-share/bot-team-share-rpc'
import { createBot, readHostBots, updateBot } from './bot-catalog'
import { publishBots, setBotHostListing } from './bot-catalog-snapshot'

const replies = vi.hoisted((): PromiseWithResolvers<{ bot: Bot }>[] => [])
const host = vi.hoisted((): { list: (() => Promise<unknown>) | null } => ({ list: null }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  callRuntimeRpc: (_target: unknown, method: string) => {
    if (method === 'bots.list') {
      return host.list?.() ?? Promise.reject(new Error('away'))
    }
    const reply = Promise.withResolvers<{ bot: Bot }>()
    replies.push(reply)
    return reply.promise
  }
}))

const hostId = 'runtime:studio'
const omar = { id: '7', source: 'github', name: 'omar' } as const
const share: BotShare = { kind: 'invite', shareId: 's1', email: 'ana@example.com', addedAt: 1 }
const bot: Bot = { ...makeBot(), updatedAt: 1, github: {}, members: [omar], shares: [share] }
const ref = { hostId, id: bot.id } as const
const shown = (): Bot => readHostBots(hostId)[0]!

beforeEach(() => {
  replies.length = 0
  host.list = null
  setBotHostListing({ hosts: [{ hostId, state: 'live' }], updateNeeded: [] })
  publishBots([bot], { threadReplies: false, webhooks: undefined }, hostId)
})

it('lists a connector and its person again as soon as their removal failed, beside another edit', async () => {
  const removed = updateBot(ref, { github: null })
  const renamed = updateBot(ref, { name: 'Renamed' })
  expect(shown()).toMatchObject({ name: 'Renamed', github: null, members: [] })

  replies[0]!.reject(new Error('refused'))
  await expect(removed).rejects.toThrow('refused')
  expect(shown()).toMatchObject({ name: 'Renamed', github: {}, members: [omar] })
  replies[1]!.resolve({ bot: { ...bot, updatedAt: 2, name: 'Renamed' } })
  await renamed
  expect(shown()).toMatchObject({ name: 'Renamed', github: {}, members: [omar] })
})

it('keeps a confirmed share removal when an edit beside it fails', async () => {
  const renamed = updateBot(ref, { name: 'Renamed' })
  const unshared = removeBotTeamShare(ref, 's1')
  replies[1]!.resolve({ bot: { ...bot, shares: [] } })
  await unshared
  replies[0]!.reject(new Error('away'))
  await expect(renamed).rejects.toThrow('away')
  expect(shown()).toMatchObject({ name: bot.name, shares: [] })
})

it('asks the computer before it takes back a change that timed out but was saved', async () => {
  const list = Promise.withResolvers<unknown>()
  host.list = () => list.promise
  const removed = updateBot(ref, { github: null })
  replies[0]!.reject(new Error('timed out'))
  await Promise.resolve()
  expect(shown().github).toBeNull()
  list.resolve({ bots: [{ ...bot, updatedAt: 2, github: null, members: [] }] })
  await expect(removed).rejects.toThrow('timed out')
  expect(shown()).toMatchObject({ github: null, members: [] })
})

it('keeps both saved changes when their answers land in reverse and the list cannot be read', async () => {
  const removed = updateBot(ref, { github: null })
  const renamed = updateBot(ref, { name: 'Renamed' })
  const paused = updateBot(ref, { paused: true })
  const both = { ...bot, github: null, members: [], name: 'Renamed' }
  replies[1]!.resolve({ bot: both })
  await renamed
  replies[0]!.resolve({ bot: { ...both, name: bot.name } })
  await removed
  replies[2]!.reject(new Error('refused'))
  await expect(paused).rejects.toThrow('refused')
  expect(shown()).toMatchObject({ name: 'Renamed', github: null, members: [], paused: false })
})

it('resumes a bot made a moment ago when its pause is refused before any list read has it', async () => {
  const made = createBot(hostId, { name: 'Fresh', agent: 'claude' })
  await vi.waitFor(() => expect(replies).toHaveLength(1))
  replies[0]!.resolve({ bot: { ...bot, id: 'bot-fresh', name: 'Fresh' } })
  await made
  const paused = updateBot({ hostId, id: 'bot-fresh' }, { paused: true })
  replies[1]!.reject(new Error('refused'))
  await expect(paused).rejects.toThrow('refused')
  expect(readHostBots(hostId).find(({ id }) => id === 'bot-fresh')?.paused).toBe(false)
})

it('keeps a resume whose answer lands before the answer to the pause', async () => {
  const paused = updateBot(ref, { paused: true })
  const resumed = updateBot(ref, { paused: false })
  replies[1]!.resolve({ bot: { ...bot, paused: false } })
  await resumed
  replies[0]!.resolve({ bot: { ...bot, paused: true } })
  await paused
  expect(shown().paused).toBe(false)
})

it('keeps a saved rename when an older one is refused and another edit is out', async () => {
  const refused = updateBot(ref, { name: 'Taken' })
  const renamed = updateBot(ref, { name: 'New' })
  const paused = updateBot(ref, { paused: true })
  replies[0]!.reject(new Error('refused'))
  await expect(refused).rejects.toThrow('refused')
  expect(shown().name).toBe('New')
  replies[1]!.resolve({ bot: { ...bot, name: 'New' } })
  await renamed
  replies[2]!.resolve({ bot: { ...bot, name: 'New', paused: true } })
  await paused
  expect(shown()).toMatchObject({ name: 'New', paused: true })
})

it('shows the older rename when the newer one is refused first', async () => {
  const renamed = updateBot(ref, { name: 'New' })
  const refused = updateBot(ref, { name: 'Taken' })
  const paused = updateBot(ref, { paused: true })
  replies[1]!.reject(new Error('refused'))
  await expect(refused).rejects.toThrow('refused')
  replies[0]!.resolve({ bot: { ...bot, name: 'New' } })
  await renamed
  expect(shown()).toMatchObject({ name: 'New', paused: true })
  replies[2]!.resolve({ bot: { ...bot, name: 'New', paused: true } })
  await paused
  expect(shown()).toMatchObject({ name: 'New', paused: true })
})
