import { createHash } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import { BotsDbWorkerClient } from '../bots/db-worker/bots-db-worker-client'
import { closeBotsDbStores, handleBotsDbRequest } from '../bots/db-worker/bots-db-worker-entry'
import { inProcessWorker } from '../worker-threads/in-process-worker.test-fixture'
import { dmKey, groupKey, type Binding } from './feishu-binding'
import type { FeishuGroupMessage, FeishuMessage } from './feishu-message'
import { acknowledgeFeishuMessage } from './feishu-replies'
import type { FeishuTransport } from './feishu-transport'
import {
  FeishuReactionRequestError,
  FeishuReplyTargetGone,
  FeishuUploadPermissionError
} from './feishu-transport'
import { drainFeishuOutbox } from './feishu-outbox'
import { FEISHU_ACK_REACTION } from './feishu-reactions'
import { feishuStore, type FeishuStore } from './feishu-store-ops'

let client: BotsDbWorkerClient, inbox: FeishuStore, binding: Binding
let owed: JournalConnectorReplyRow[]
const changed = vi.fn()
const api = { reply: vi.fn<FeishuTransport['reply']>(), upload: vi.fn<FeishuTransport['upload']>() }
const reactionApi = {
  reply: vi.fn<FeishuTransport['reply']>(),
  upload: vi.fn<FeishuTransport['upload']>(),
  addReaction: vi.fn<NonNullable<FeishuTransport['addReaction']>>(),
  removeReaction: vi.fn<NonNullable<FeishuTransport['removeReaction']>>()
}
beforeEach(async () => {
  client = new BotsDbWorkerClient(inProcessWorker(handleBotsDbRequest).factory)
  inbox = feishuStore(client, ':memory:')
  const b = await inbox.add('scope', 'bot', {
    appId: 'cli_demo',
    sealedSecret: 'sealed',
    group: { chatIds: ['oc_group'], senders: ['ou_member'] }
  })
  await inbox.pair('scope', b, {
    chat_type: 'p2p',
    message_type: 'text',
    sender_id: 'ou_owner',
    chat_id: 'oc_private',
    message_id: 'om_pair',
    event_id: 'pair',
    create_time: '1800000000000',
    content: 'pair'
  })
  ;[binding] = await inbox.bindings('scope')
  api.reply.mockReset().mockResolvedValue(undefined)
  api.upload.mockReset().mockResolvedValue('file_fixture')
  reactionApi.reply.mockReset().mockResolvedValue(undefined)
  reactionApi.upload.mockReset().mockResolvedValue('file_fixture')
  reactionApi.addReaction.mockReset().mockResolvedValue('reaction_1')
  reactionApi.removeReaction.mockReset().mockResolvedValue(undefined)
  owed = []
  changed.mockClear()
})
afterEach(() => {
  client.dispose()
  closeBotsDbStores()
  vi.restoreAllMocks()
})
async function admit(mid: string, outcome: 'answered' | 'no_answer' | 'failed' = 'answered') {
  await inbox.accept(binding, {
    chat_type: 'p2p',
    message_type: 'text',
    sender_id: 'ou_owner',
    chat_id: 'oc_private',
    message_id: mid,
    event_id: `e_${mid}`,
    create_time: '1800000000001',
    content: 'synthetic'
  })
  owed.push({
    account: binding.account,
    conversation: dmKey(binding),
    deliveryId: mid,
    sessionId: 'session',
    epoch: 'one',
    messageId: mid,
    queued: false,
    fill: { outcome, answerDeliveryId: mid, filledAt: 1 }
  })
}
const drain = (
  beforeSettle: (mid: string) => void = () => {},
  activeBinding = binding,
  transport = api
) =>
  drainFeishuOutbox(
    transport,
    {
      readOwed: async (_, after, limit) =>
        owed.filter((r) => after === null || r.deliveryId > after).slice(0, limit),
      sent: async (keys) => {
        beforeSettle(keys[0].deliveryId)
        owed = owed.filter(
          (r) => !keys.some((k) => k.account === r.account && k.deliveryId === r.deliveryId)
        )
      }
    },
    inbox,
    activeBinding,
    new AbortController().signal,
    () => true,
    changed
  )

it('adds the OnIt reaction once and removes it only after the final reply', async () => {
  await admit('om_reaction')
  await acknowledgeFeishuMessage(
    reactionApi,
    inbox,
    binding,
    'om_reaction',
    AbortSignal.timeout(1_000),
    () => true
  )
  await acknowledgeFeishuMessage(
    reactionApi,
    inbox,
    binding,
    'om_reaction',
    AbortSignal.timeout(1_000),
    () => true
  )
  expect(reactionApi.addReaction).toHaveBeenCalledOnce()
  expect(reactionApi.addReaction).toHaveBeenCalledWith('om_reaction', FEISHU_ACK_REACTION)
  await drain(undefined, binding, reactionApi)
  expect(reactionApi.reply).toHaveBeenCalledOnce()
  expect(reactionApi.removeReaction).toHaveBeenCalledWith('om_reaction', 'reaction_1')
  expect(reactionApi.addReaction.mock.invocationCallOrder[0]).toBeLessThan(
    reactionApi.reply.mock.invocationCallOrder[0]
  )
  expect(reactionApi.reply.mock.invocationCallOrder[0]).toBeLessThan(
    reactionApi.removeReaction.mock.invocationCallOrder[0]
  )
})

it('falls back to one text acknowledgement after a definite reaction failure', async () => {
  await admit('om_reaction_failed')
  reactionApi.addReaction.mockRejectedValueOnce(
    new FeishuReactionRequestError('no reaction permission', true)
  )
  await acknowledgeFeishuMessage(
    reactionApi,
    inbox,
    binding,
    'om_reaction_failed',
    AbortSignal.timeout(1_000),
    () => true
  )
  expect(reactionApi.reply).toHaveBeenCalledOnce()
  await drain(undefined, binding, reactionApi)
  expect(reactionApi.reply).toHaveBeenCalledTimes(2)
  expect(reactionApi.removeReaction).not.toHaveBeenCalled()
})

it('keeps an uncertain reaction result for list cleanup', async () => {
  await admit('om_reaction_uncertain')
  reactionApi.addReaction.mockRejectedValueOnce(new Error('request timed out'))
  await acknowledgeFeishuMessage(
    reactionApi,
    inbox,
    binding,
    'om_reaction_uncertain',
    AbortSignal.timeout(1_000),
    () => true
  )
  expect(reactionApi.reply).not.toHaveBeenCalled()
  await drain(undefined, binding, reactionApi)
  expect(reactionApi.removeReaction).toHaveBeenCalledWith('om_reaction_uncertain', undefined)
})

it('removes the receipt reaction after every part of a split final reply', async () => {
  await admit('om_reaction_parts')
  owed[0].fill = { ...owed[0].fill!, prose: 'x'.repeat(9000) }
  await acknowledgeFeishuMessage(
    reactionApi,
    inbox,
    binding,
    'om_reaction_parts',
    AbortSignal.timeout(1_000),
    () => true
  )
  await drain(undefined, binding, reactionApi)
  expect(reactionApi.reply).toHaveBeenCalledTimes(3)
  const lastReply = reactionApi.reply.mock.invocationCallOrder.at(-1)!
  expect(reactionApi.removeReaction.mock.invocationCallOrder[0]).toBeGreaterThan(lastReply)
})

it('removes the receipt reaction when the final reply window has expired', async () => {
  await admit('om_reaction_expired')
  await acknowledgeFeishuMessage(
    reactionApi,
    inbox,
    binding,
    'om_reaction_expired',
    AbortSignal.timeout(1_000),
    () => true
  )
  await inbox.postWindowStart(binding.account, 'om_reaction_expired', 1)
  vi.spyOn(Date, 'now').mockReturnValue(60 * 60_000)
  await drain(undefined, binding, reactionApi)
  expect(reactionApi.reply).not.toHaveBeenCalled()
  expect(reactionApi.removeReaction).toHaveBeenCalledWith('om_reaction_expired', 'reaction_1')
  expect(await inbox.replyState(binding.account, 'om_reaction_expired')).toMatchObject({
    done: true,
    review: true
  })
})

it('settles a group message independently and releases only its topic queue', async () => {
  const first: FeishuGroupMessage = {
    chat_type: 'topic_group',
    message_type: 'text',
    sender_id: 'ou_member',
    chat_id: 'oc_group',
    message_id: 'om_first',
    event_id: 'e_first',
    create_time: '1800000000001',
    content: 'first',
    group: {
      chatId: 'oc_group',
      tenant: 'tenant',
      rootId: 'om_root',
      inThread: true,
      sender: 'ou_member'
    }
  }
  const followUp = { ...first, message_id: 'om_second', event_id: 'e_second' }
  const other = {
    ...first,
    message_id: 'om_elsewhere',
    event_id: 'e_elsewhere',
    group: { ...first.group, rootId: 'om_elsewhere' }
  }
  await inbox.accept(binding, first)
  await inbox.admitted(binding.account, first.message_id)
  await inbox.accept(binding, followUp)
  await inbox.accept(binding, other)
  await inbox.accept(binding, { ...first, event_id: 'e_replayed' })
  expect((await inbox.next(binding.account))?.mid).toBe('om_elsewhere')
  await inbox.admitted(binding.account, other.message_id)
  expect(await inbox.next(binding.account)).toBeUndefined()
  const progress = () =>
    acknowledgeFeishuMessage(
      api,
      inbox,
      binding,
      first.message_id,
      AbortSignal.timeout(1_000),
      () => true,
      first.group
    )
  await progress()
  await progress()
  owed.push({
    account: binding.account,
    conversation: groupKey(binding, first.group),
    deliveryId: first.message_id,
    sessionId: 'topic-session',
    epoch: 'one',
    messageId: first.message_id,
    queued: false,
    fill: { outcome: 'answered', answerDeliveryId: first.message_id, filledAt: 1, prose: 'Answer' }
  })
  api.reply.mockRejectedValueOnce(new Error('lost response'))
  await expect(drain()).rejects.toThrow('another attempt')
  expect(await inbox.next(binding.account)).toBeUndefined()
  await drain()
  await drain()
  const receipts = api.reply.mock.calls.map(([mid, chat, reply, uuid, thread]) => ({
    mid,
    chat,
    kind: reply.type,
    uuid,
    root: thread?.rootId
  }))
  expect(receipts).toEqual([
    { mid: 'om_first', chat: 'oc_group', kind: 'text', uuid: expect.any(String), root: 'om_root' },
    { mid: 'om_first', chat: 'oc_group', kind: 'text', uuid: expect.any(String), root: 'om_root' },
    { mid: 'om_first', chat: 'oc_group', kind: 'text', uuid: expect.any(String), root: 'om_root' }
  ])
  expect(receipts[0].uuid).not.toBe(receipts[1].uuid)
  expect(receipts[1].uuid).toBe(receipts[2].uuid)
  expect((await inbox.next(binding.account))?.mid).toBe('om_second')
})

it.each(['upload', 'file reply'])(
  'stops further posts if the retry window expires during the %s',
  async (phase) => {
    await admit('om_target')
    await inbox.stageFile(binding.account, 'om_target', 'receipt.txt', Buffer.from('one'))
    let time = 1000
    vi.spyOn(Date, 'now').mockImplementation(() => time)
    await inbox.postWindowStart(binding.account, 'om_target', time)
    const calls: string[] = []
    const record = (part: string) => {
      calls.push(part)
      if (part === phase) {
        time += 55 * 60_000
      }
    }
    api.upload.mockImplementation(async () => {
      record('upload')
      return 'file_fixture'
    })
    api.reply.mockImplementation(async () => record('file reply'))
    await drain()
    await drain()
    expect(calls).toEqual(phase === 'upload' ? ['upload'] : ['upload', 'file reply'])
    expect(owed).toEqual([])
    expect(changed).toHaveBeenCalledTimes(1)
    expect(await inbox.needsReview(binding.account)).toBe(true)
    expect(await inbox.artifact(binding.account, 'om_target')).toMatchObject({
      key: 'file_fixture',
      posted: phase === 'upload' ? 0 : 1
    })
  }
)
it('delivers a file-only success once and settles the original without a no-answer fallback', async () => {
  await admit('om_target', 'no_answer')
  await inbox.stageFile(binding.account, 'om_target', 'receipt.txt', Buffer.from('one'))
  await drain()
  await drain()
  expect(api.upload).toHaveBeenCalledOnce()
  expect(api.reply).toHaveBeenCalledOnce()
  expect(api.reply.mock.calls[0][0]).toBe('om_target')
  expect(api.reply.mock.calls[0][2]).toEqual({
    type: 'file',
    content: { file_key: 'file_fixture' }
  })
  expect(owed).toEqual([])
  expect(changed).not.toHaveBeenCalled()
})
it('retires a recalled original and retries only the transient failure after delivering later rows', async () => {
  for (const mid of ['om_a', 'om_b', 'om_c']) {
    await admit(mid)
  }
  const sent = api.reply
    .mockRejectedValueOnce(new FeishuReplyTargetGone())
    .mockRejectedValueOnce(new Error('Temporary error'))
    .mockResolvedValue(undefined)
  await expect(drain()).rejects.toThrow('another attempt')
  expect(owed.map((r) => r.deliveryId)).toEqual(['om_b'])
  await drain()
  expect(owed).toEqual([])
  expect(sent.mock.calls.map(([mid]) => mid)).toEqual(['om_a', 'om_b', 'om_c', 'om_b'])
  expect(sent.mock.calls[1][3]).toBe(sent.mock.calls[3][3])
  expect(changed).toHaveBeenCalledTimes(1)
})

it('opens the first POST window only after the upload succeeds', async () => {
  await admit('om_a', 'no_answer')
  await inbox.stageFile(binding.account, 'om_a', 'demo.txt', Buffer.from('one'))
  let time = 1000
  vi.spyOn(Date, 'now').mockImplementation(() => time)
  api.upload.mockRejectedValueOnce(new Error('offline')).mockImplementationOnce(async () => {
    time += 60 * 60_000
    return 'file_fixture'
  })
  await expect(drain()).rejects.toThrow('another attempt')
  expect((await inbox.replyState(binding.account, 'om_a'))?.firstPost).toBeNull()
  await drain()
  expect(api.reply).toHaveBeenCalledOnce()
  expect(await inbox.replyState(binding.account, 'om_a')).toMatchObject({
    firstPost: time,
    done: true,
    review: false
  })
})
it('settles an already-confirmed file-only reply after restart even if its window has closed', async () => {
  await admit('om_a', 'no_answer')
  await inbox.stageFile(binding.account, 'om_a', 'one.txt', Buffer.from('a'))
  await inbox.uploaded(binding.account, 'om_a', 'file_one')
  await inbox.postWindowStart(binding.account, 'om_a', 1)
  await inbox.filePosted(binding.account, 'om_a')
  const send = api.reply
  await drain()
  expect(send).not.toHaveBeenCalled()
  expect(owed).toEqual([])
  expect(await inbox.needsReview(binding.account)).toBe(false)
})
it('retains a failed turn’s file across a transient reply error and clears the bytes on settlement', async () => {
  await admit('om_a', 'failed')
  await inbox.stageFile(binding.account, 'om_a', 'one.txt', Buffer.from('a'))
  const send = api.reply
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(undefined)
  await expect(drain()).rejects.toThrow('another attempt')
  expect((await inbox.artifact(binding.account, 'om_a'))?.bytes).toBeInstanceOf(Uint8Array)
  await drain()
  expect(send).toHaveBeenCalledTimes(2)
  expect(await inbox.artifact(binding.account, 'om_a')).toBeUndefined()
  await expect(
    inbox.stageFile(binding.account, 'om_a', 'two.txt', Buffer.from('b'))
  ).rejects.toThrow()
  expect(owed).toEqual([])
})
it('keeps a failed checkpoint owed without blocking other rows or resending a settled reply', async () => {
  for (const mid of ['om_a', 'om_b', 'om_c']) {
    await admit(mid)
  }
  const send = api.reply
    .mockRejectedValueOnce(new FeishuReplyTargetGone())
    .mockResolvedValue(undefined)
  vi.spyOn(inbox, 'finishReply').mockRejectedValueOnce(new Error('review checkpoint unavailable'))
  await expect(
    drain((mid) => {
      if (mid === 'om_b') {
        throw new Error('journal unavailable')
      }
    })
  ).rejects.toThrow('another attempt')
  expect(owed.map((r) => r.deliveryId)).toEqual(['om_a', 'om_b'])
  expect((await inbox.replyState(binding.account, 'om_b'))?.done).toBe(true)
  send.mockRejectedValueOnce(new FeishuReplyTargetGone())
  await drain()
  expect(owed).toEqual([])
  expect(send.mock.calls.map(([mid]) => mid)).toEqual(['om_a', 'om_b', 'om_c', 'om_a'])
  expect(changed).toHaveBeenCalledTimes(1)
})

it('keeps a denied tenant upload owed until the app permission is published', async () => {
  await admit('om_upload')
  await inbox.stageFile(binding.account, 'om_upload', 'receipt.txt', Buffer.from('synthetic'))
  api.upload.mockRejectedValueOnce(new FeishuUploadPermissionError())
  await expect(drain()).rejects.toBeInstanceOf(FeishuUploadPermissionError)
  expect(owed).toHaveLength(1)
  expect(api.reply).not.toHaveBeenCalled()
  await drain()
  expect(owed).toHaveLength(0)
  expect(api.reply.mock.calls[0][0]).toBe('om_upload')
})

it('retries a long final reply by chunk with a stable uuid for each chunk', async () => {
  await admit('om_long')
  owed[0].fill = { ...owed[0].fill!, prose: 'x'.repeat(9000) }
  api.reply
    .mockImplementationOnce(async () => {})
    .mockImplementationOnce(async () => {
      throw new Error('transient')
    })
    .mockResolvedValue(undefined)
  await expect(drain()).rejects.toThrow('another attempt')
  expect(api.reply).toHaveBeenCalledTimes(2)
  await drain()
  expect(owed).toEqual([])
  const uuids = api.reply.mock.calls.map(([, , , uuid]) => uuid)
  expect(uuids[0]).toBe(uuids[2])
  expect(uuids[1]).toBe(uuids[3])
  expect(new Set([uuids[0], uuids[1], uuids[4]]).size).toBe(3)
})

it('keeps the legacy uuid for a single-part final reply', async () => {
  await admit('om_one')
  owed[0].fill = { ...owed[0].fill!, prose: 'short answer' }
  await drain()
  const uuid = createHash('sha256')
    .update(JSON.stringify([binding.account, 'om_one']))
    .digest('hex')
    .slice(0, 48)
  expect(api.reply.mock.calls[0][3]).toBe(uuid)
})

it('does not send a queued group reply after its sender is removed from the rules', async () => {
  const group: FeishuGroupMessage = {
    chat_type: 'topic_group',
    message_type: 'text',
    sender_id: 'ou_member',
    chat_id: 'oc_group',
    message_id: 'om_queued',
    event_id: 'e_queued',
    create_time: '1800000000001',
    content: 'queued',
    group: {
      chatId: 'oc_group',
      tenant: 'tenant',
      rootId: 'om_root',
      inThread: true,
      sender: 'ou_member'
    }
  }
  await inbox.accept(binding, group)
  await inbox.admitted(binding.account, group.message_id)
  owed.push({
    account: binding.account,
    conversation: groupKey(binding, group.group),
    deliveryId: group.message_id,
    sessionId: 'topic-session',
    epoch: 'one',
    messageId: group.message_id,
    queued: false,
    fill: { outcome: 'answered', answerDeliveryId: group.message_id, filledAt: 1, prose: 'Answer' }
  })
  await inbox.updateRules(binding.account, [], { chatIds: ['oc_group'], senders: [] })
  const [cleared] = await inbox.bindings('scope')
  await drain(undefined, cleared)
  expect(api.reply).not.toHaveBeenCalled()
  expect(owed).toEqual([])
  expect((await inbox.replyState(cleared.account, group.message_id))?.done).toBe(true)

  await drain(undefined, cleared)
  expect(api.reply).not.toHaveBeenCalled()
  expect(owed).toEqual([])
})

it('does not send a queued DM reply after its sender is removed from the allowlist', async () => {
  await inbox.updateRules(binding.account, ['ou_member'], binding.group)
  const [allowed] = await inbox.bindings('scope')
  const message: FeishuMessage = {
    chat_type: 'p2p',
    message_type: 'text',
    sender_id: 'ou_member',
    chat_id: 'oc_member',
    message_id: 'om_queued_dm',
    event_id: 'e_queued_dm',
    create_time: '1800000000001',
    content: 'queued'
  }
  await inbox.accept(allowed, message)
  await inbox.admitted(binding.account, message.message_id)
  const dm = { chatId: message.chat_id, sender: message.sender_id }
  owed.push({
    account: binding.account,
    conversation: dmKey(allowed, dm),
    deliveryId: message.message_id,
    sessionId: 'dm-session',
    epoch: 'one',
    messageId: message.message_id,
    queued: false,
    fill: {
      outcome: 'answered',
      answerDeliveryId: message.message_id,
      filledAt: 1,
      prose: 'Answer'
    }
  })
  await inbox.updateRules(binding.account, [], binding.group)
  const [cleared] = await inbox.bindings('scope')

  await drain(undefined, cleared)

  expect(api.reply).not.toHaveBeenCalled()
  expect(owed).toEqual([])
  expect((await inbox.replyState(cleared.account, message.message_id))?.done).toBe(true)

  await drain(undefined, cleared)
  expect(api.reply).not.toHaveBeenCalled()
  expect(owed).toEqual([])
})

it('keeps an owed reply when its Feishu route is not available yet', async () => {
  owed.push({
    account: binding.account,
    conversation: { source: 'feishu-local', externalId: 'missing-route' },
    deliveryId: 'om_missing',
    sessionId: 'dm-session',
    epoch: 'one',
    messageId: 'om_missing',
    queued: false,
    fill: {
      outcome: 'answered',
      answerDeliveryId: 'om_missing',
      filledAt: 1,
      prose: 'Answer'
    }
  })

  await drain()

  expect(api.reply).not.toHaveBeenCalled()
  expect(owed).toHaveLength(1)
})

it.each(['quiet', 'unattributed', 'stop_covered'] as const)(
  'settles a %s row without posting its prose',
  async (outcome) => {
    await admit('om_silent')
    owed[0].fill = {
      outcome,
      answerDeliveryId: 'om_silent',
      filledAt: 1,
      prose: 'This must not be posted.'
    }
    await acknowledgeFeishuMessage(
      reactionApi,
      inbox,
      binding,
      'om_silent',
      AbortSignal.timeout(1_000),
      () => true
    )

    await drain(undefined, binding, reactionApi)

    expect(reactionApi.reply).not.toHaveBeenCalled()
    expect(reactionApi.removeReaction).toHaveBeenCalledWith('om_silent', 'reaction_1')
    expect(owed).toEqual([])
    expect(await inbox.replyState(binding.account, 'om_silent')).toMatchObject({ done: true })
  }
)

it('falls back to the outcome sentence when prose is only escapes and whitespace', async () => {
  await admit('om_blank_prose')
  owed[0].fill = {
    outcome: 'answered',
    answerDeliveryId: 'om_blank_prose',
    filledAt: 1,
    prose: '\u001b[31m  \u001b[0m\u0000\u0008'
  }

  await drain()

  expect(api.reply).toHaveBeenCalledOnce()
  expect(api.reply.mock.calls[0][2]).toEqual({
    type: 'post',
    content: {
      zh_cn: {
        title: '',
        content: [[{ tag: 'md', text: 'Done on Orca, without a written answer.' }]]
      }
    }
  })
  expect(await inbox.replyState(binding.account, 'om_blank_prose')).toMatchObject({ done: true })
})
