import { expect, it, onTestFinished, vi } from 'vitest'
import { makeTestBot } from '../../../shared/bots/bot.test-fixture'
import { readHostBots, updateBot } from './bot-catalog'
import { publishBots, setBotHostListing } from './bot-catalog-snapshot'

const rpc = vi.hoisted(() => vi.fn())
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: rpc }))

it('keeps the confirmed deletion permission offline across failed and overlapping edits', async () => {
  const hostId = 'runtime:paired'
  const bot = makeTestBot({ allowChatDeletion: true })
  const target = { hostId, id: bot.id } as const
  const allowed = () => readHostBots(hostId)[0]?.allowChatDeletion
  onTestFinished(() => {
    setBotHostListing({ hosts: [{ hostId: 'local', state: 'live' }], updateNeeded: [] })
  })
  setBotHostListing({ hosts: [{ hostId, state: 'live' }], updateNeeded: [] })
  publishBots([bot], undefined, hostId)
  rpc.mockRejectedValueOnce(new Error('offline'))
  const revoke = updateBot(target, { allowChatDeletion: false })
  setBotHostListing({ hosts: [{ hostId, state: 'offline' }], updateNeeded: [] })
  await expect(revoke).rejects.toThrow('offline')
  expect(allowed()).toBe(true)

  const earlier = Promise.withResolvers<never>()
  rpc.mockReturnValueOnce(earlier.promise)
  const retry = updateBot(target, { allowChatDeletion: false })
  rpc.mockResolvedValueOnce({ bot: { ...bot, allowChatDeletion: false } })
  const later = updateBot(target, { allowChatDeletion: false })
  earlier.reject(new Error('timeout'))
  await expect(retry).rejects.toThrow('timeout')
  await later
  expect(allowed()).toBe(false)
})
