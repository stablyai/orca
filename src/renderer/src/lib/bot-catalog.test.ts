import { expect, it, onTestFinished, vi } from 'vitest'
import { makeTestBot } from '../../../shared/bots/bot.test-fixture'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { toRelayedWslHostEnvironmentId } from '../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { retainKeptBotHostLists } from './bot-host-kept-lists'
import { readHostBots, updateBot } from './bot-catalog'
import { publishBots, setBotHostListing } from './bot-catalog-snapshot'

const rpc = vi.hoisted(() => vi.fn())
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: rpc }))

const bot = makeTestBot({ allowChatDeletion: true })
const unlist = () =>
  setBotHostListing({ hosts: [{ hostId: 'local', state: 'live' }], updateNeeded: [] })

function listPairedBot(hostId: ExecutionHostId = 'runtime:paired') {
  replaceRuntimeEnvironmentRevisions([{ id: 'paired', createdAt: 1 }])
  onTestFinished(() => {
    unlist()
    retainKeptBotHostLists(new Map())
    replaceRuntimeEnvironmentRevisions([])
    rpc.mockReset()
  })
  setBotHostListing({ hosts: [{ hostId, state: 'live' }], updateNeeded: [] })
  publishBots([bot], { threadReplies: false, webhooks: undefined }, hostId)
  return {
    target: { hostId, id: bot.id },
    allowed: () => readHostBots(hostId)[0]?.allowChatDeletion,
    offline: () => setBotHostListing({ hosts: [{ hostId, state: 'offline' }], updateNeeded: [] })
  }
}

it('keeps the confirmed deletion permission offline across failed and overlapping edits', async () => {
  const { target, allowed, offline } = listPairedBot()
  rpc.mockRejectedValueOnce(new Error('offline'))
  const revoke = updateBot(target, { allowChatDeletion: false })
  offline()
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

it('keeps just the confirmed permission when reloading an offline relayed host', async () => {
  const hostId = toRuntimeExecutionHostId(
    toRelayedWslHostEnvironmentId({ pairedEnvironmentId: 'paired', hostEnvironmentId: 'wsl' })
  )
  const { target, offline } = listPairedBot(hostId)
  offline()
  rpc.mockResolvedValueOnce({ bot: { ...bot, allowChatDeletion: false } })
  await updateBot(target, { allowChatDeletion: false, name: 'Optimistic' })
  unlist()
  offline()
  expect(readHostBots(hostId)[0]).toMatchObject({ name: 'Reviewer', allowChatDeletion: false })
})

it('discards a retired pairing’s reply and never sends its queued grant to the replacement', async () => {
  const { target, allowed, offline } = listPairedBot()
  const sent = Promise.withResolvers<void>()
  const reply = Promise.withResolvers<{ bot: typeof bot }>()
  let replacement = makeTestBot({ allowChatDeletion: false })
  rpc
    .mockImplementationOnce(() => {
      sent.resolve()
      return reply.promise
    })
    .mockImplementationOnce((_host, _method, { updates }) => {
      replacement = { ...replacement, ...updates }
      return { bot: replacement }
    })
  const grant = updateBot(target, { allowChatDeletion: true })
  await sent.promise
  const retry = updateBot(target, { allowChatDeletion: true })
  offline()
  replaceRuntimeEnvironmentRevisions([{ id: 'paired', createdAt: 2 }], {
    retired: ['paired'],
    sameHost: []
  })
  publishBots([replacement], { threadReplies: false, webhooks: undefined }, target.hostId)
  reply.resolve({ bot })
  const results = await Promise.allSettled([grant, retry])
  expect(replacement.allowChatDeletion).toBe(false)
  expect(results.map((result) => result.status)).toEqual(['rejected', 'rejected'])
  expect(allowed()).toBe(false)
})
