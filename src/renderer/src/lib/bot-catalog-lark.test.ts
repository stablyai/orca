// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import type { BotLarkLink } from '#shared/bot-types'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import { refreshBotHost, updateBot } from './bot-catalog'
import { publishBots, readHostBots, setBotHostListing } from './bot-catalog-snapshot'

const rpc = vi.hoisted(() => vi.fn())
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: rpc }))
const hostId = 'runtime:paired'
const appId = 'cli_design'
const chatId = 'oc_design'
const link: BotLarkLink = { appId, region: 'feishu', groupRules: [{ chatId, allText: false }] }
const bot = makeTestBot({ larkApps: [link] })
const target = { hostId, id: bot.id } as const
const defaults = { allText: true }

function list(state: 'offline' | 'live') {
  setBotHostListing({
    hosts: [
      { hostId: 'local', state: 'live' },
      { hostId, state }
    ],
    updateNeeded: []
  })
}

afterEach(() => {
  setBotHostListing({ hosts: [{ hostId: 'local', state: 'live' }], updateNeeded: [] })
  rpc.mockReset()
})

it('shows confirmed defaults through a failed list read until a newer host list arrives', async () => {
  list('live')
  publishBots([bot], undefined, hostId)
  const saved = { ...bot, larkApps: [{ ...link, groupDefaults: defaults }] }
  rpc.mockResolvedValueOnce({ bot: saved }).mockRejectedValueOnce(new Error('list unavailable'))
  await updateBot(target, { setLarkGroupRule: { appId, defaults } })
  const confirmed = readHostBots(hostId)[0]?.larkApps
  rpc.mockResolvedValueOnce({ bots: [bot] })
  await refreshBotHost(hostId)
  expect(confirmed).toEqual([{ ...link, groupDefaults: defaults }])
  expect(readHostBots(hostId)[0]?.larkApps).toEqual([link])
})

it('keeps an accepted exception removal across a concurrent rejected default save and a new connection', async () => {
  list('live')
  publishBots([bot], undefined, hostId)
  const pending = Promise.withResolvers<{ bot: typeof bot }>()
  rpc.mockReturnValueOnce(pending.promise).mockRejectedValueOnce(new Error('disconnected'))
  const remove = updateBot(target, { setLarkGroupRule: { appId, rule: { chatId } } })
  const refused = expect(
    updateBot(target, { setLarkGroupRule: { appId, defaults } })
  ).rejects.toThrow('disconnected')
  const current = readHostBots(hostId)[0]!
  expect(current.larkApps).toEqual([link])
  const added = { appId: 'cli_new', region: 'lark' } as const
  publishBots(
    [{ ...current, name: 'Renamed', larkApps: [...current.larkApps!, added] }],
    undefined,
    hostId
  )
  list('offline')
  pending.resolve({ bot: { ...bot, larkApps: [{ ...link, groupRules: [] }] } })
  await Promise.all([remove, refused])
  expect(readHostBots(hostId)[0]).toMatchObject({ name: 'Renamed' })
  expect(readHostBots(hostId)[0]?.larkApps).toEqual([{ ...link, groupRules: [] }, added])
})
