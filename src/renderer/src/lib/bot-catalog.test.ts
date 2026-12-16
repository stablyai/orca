import { expect, it, onTestFinished, vi } from 'vitest'
import { makeTestBot } from '../../../shared/bots/bot.test-fixture'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { toRelayedWslHostEnvironmentId } from '../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { resendBotTeamShare } from '@/components/bots/team-share/bot-team-share-rpc'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { retainKeptBotHostLists } from './bot-host-kept-lists'
import { readHostBots, refreshBotHost, updateBot } from './bot-catalog'
import { publishBots, setBotHostListing } from './bot-catalog-snapshot'

const rpc = vi.hoisted(() => vi.fn())
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: rpc }))

const bot = makeTestBot({ allowChatDeletion: true })
const unlist = () =>
  setBotHostListing({ hosts: [{ hostId: 'local', state: 'live' }], updateNeeded: [] })

function listPairedBot(hostId: ExecutionHostId = 'runtime:paired', initial = bot) {
  replaceRuntimeEnvironmentRevisions([{ id: 'paired', createdAt: 1 }])
  onTestFinished(() => {
    unlist()
    retainKeptBotHostLists(new Map())
    replaceRuntimeEnvironmentRevisions([])
    rpc.mockReset()
  })
  setBotHostListing({ hosts: [{ hostId, state: 'live' }], updateNeeded: [] })
  publishBots([initial], { threadReplies: false, webhooks: undefined }, hostId)
  return {
    target: { hostId, id: initial.id },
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

it.each([true, false])(
  'keeps confirmed allowChatDeletion=%s when a list read during the save arrives late',
  async (allowChatDeletion) => {
    const previous = makeTestBot({ allowChatDeletion: !allowChatDeletion })
    const { target, allowed, offline } = listPairedBot('runtime:paired', previous)
    const saving = Promise.withResolvers<void>()
    const saved = Promise.withResolvers<{ bot: typeof bot }>()
    const stale = Promise.withResolvers<{ bots: (typeof bot)[] }>()
    const finalRead = Promise.withResolvers<void>()
    rpc
      .mockImplementationOnce(() => {
        saving.resolve()
        return saved.promise
      })
      .mockReturnValueOnce(stale.promise)
      .mockImplementationOnce(async () => {
        finalRead.resolve()
        throw new Error('disconnected')
      })

    const update = updateBot(target, { allowChatDeletion })
    await saving.promise
    const refresh = refreshBotHost(target.hostId)
    saved.resolve({ bot: { ...bot, allowChatDeletion } })
    // Let the save queue its final refresh behind the outstanding list.
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(allowed()).toBe(allowChatDeletion)
    stale.resolve({ bots: [previous] })
    await Promise.all([refresh, finalRead.promise, update])

    const live = allowed()
    unlist()
    offline()
    expect({ live, offline: allowed() }).toEqual({
      live: allowChatDeletion,
      offline: allowChatDeletion
    })
  }
)

it.each([true, false])(
  'keeps confirmed allowChatDeletion=%s when a resend reply arrives late',
  async (allowChatDeletion) => {
    const invite = { kind: 'invite', shareId: 's1', email: 'a@example.com', addedAt: 1 } as const
    const previous = makeTestBot({ allowChatDeletion: !allowChatDeletion, shares: [invite] })
    const { target, allowed, offline } = listPairedBot('runtime:paired', previous)
    const shares = [{ ...invite, emailedAt: 2 }]
    const answer = { bot: { ...previous, shares, updatedAt: 2 }, emailed: false }
    const reply = Promise.withResolvers<typeof answer>()
    const finalRead = Promise.withResolvers<void>()
    rpc
      .mockReturnValueOnce(reply.promise)
      .mockResolvedValueOnce({ bot: { ...previous, allowChatDeletion } })
      .mockImplementationOnce(async () => {
        finalRead.resolve()
        throw new Error('disconnected')
      })

    const resend = resendBotTeamShare(target, invite.shareId)
    await updateBot(target, { allowChatDeletion })
    expect(allowed()).toBe(allowChatDeletion)
    reply.resolve(answer)
    expect(await resend).toBe(answer)
    await finalRead.promise
    expect(answer).toMatchObject({ bot: { allowChatDeletion: !allowChatDeletion }, emailed: false })
    expect(readHostBots(target.hostId)[0]).toMatchObject({ shares, updatedAt: 2 })
    const live = allowed()
    offline()
    expect({ live, offline: allowed() }).toEqual({
      live: allowChatDeletion,
      offline: allowChatDeletion
    })
  }
)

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
