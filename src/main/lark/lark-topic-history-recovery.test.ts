import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setSecretStore } from '#shared/secure-storage/secret-store'
import {
  APP_PIP,
  APP_SCOUT,
  cleanupTopicHarness,
  createTopicHarness,
  historyTextMsg,
  type TopicHarnessTracker
} from './__tests__/lark-topic-test-harness'

import { LarkRestClient } from './lark-rest-client'

const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')

describe('Feishu/Lark group topic context edge cases (watermark, member pagination, deleted-chat recovery)', () => {
  const tracker: TopicHarnessTracker = { dirs: [], servers: [], services: [] }
  let previousSecretStore: PropertyDescriptor | undefined

  beforeEach(() => {
    previousSecretStore = Object.getOwnPropertyDescriptor(globalThis, SECRET_STORE_SLOT)
    const unused = () => {
      throw new Error('unused')
    }
    setSecretStore({
      isEncryptionAvailable: () => false,
      describeProtectionGap: () => null,
      encryptString: unused,
      decryptString: unused
    })
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    Object.defineProperty(
      globalThis,
      SECRET_STORE_SLOT,
      previousSecretStore ?? { value: undefined, writable: true, configurable: true }
    )
    await cleanupTopicHarness(tracker)
  })

  const createHarness = (options?: Parameters<typeof createTopicHarness>[1]) =>
    createTopicHarness(tracker, options)

  it('keeps recent context when the root read fails and recovers the root on the next turn', async () => {
    const threadId = 'omt_missing_root'
    const rootId = 'om_root'
    const root = historyTextMsg({
      id: rootId,
      threadId,
      createTime: '1700000000000',
      senderId: 'ou_member_sam',
      senderType: 'user',
      text: 'Investigate the deployment'
    })
    const reply = (id: string, offset: number, text: string, deleted = false) =>
      historyTextMsg({
        id,
        threadId,
        rootId,
        createTime: String(1700000000000 + offset),
        senderId: 'ou_member_sam',
        senderType: 'user',
        text,
        deleted
      })
    const threadMessages = [
      root,
      ...Array.from({ length: 48 }, (_, i) => reply(`om_deleted_${i}`, i + 1, '', true)),
      reply('om_region', 50, 'The incident affects EU'),
      reply('om_rollback', 51, 'Rollback is ready'),
      reply('om_ask', 52, '@_user_1 what is the status?')
    ]
    const { fake, push, stateStore } = await createHarness({
      threadMessages: { [threadId]: threadMessages }
    })

    const originalListMessages = LarkRestClient.prototype.listMessages
    let rootAvailable = false
    vi.spyOn(LarkRestClient.prototype, 'listMessages').mockImplementation(async function (
      this: LarkRestClient,
      input
    ) {
      if (
        input.containerId === threadId &&
        input.sortType === 'ByCreateTimeAsc' &&
        !rootAvailable
      ) {
        throw new Error('root page unavailable')
      }
      return originalListMessages.call(this, input)
    })

    await push(APP_SCOUT, {
      id: 'om_ask',
      threadId,
      rootId,
      createTime: '1700000000052',
      text: '@_user_1 what is the status?'
    })
    await vi.waitFor(() => expect(fake.turns).toHaveLength(1))
    expect(fake.turns[0]?.asker?.context).toEqual([
      { kind: 'more' },
      { kind: 'earlier', userId: 'ou_member_sam', name: 'Sam', text: 'The incident affects EU' },
      { kind: 'earlier', userId: 'ou_member_sam', name: 'Sam', text: 'Rollback is ready' }
    ])
    expect(stateStore.findThread(APP_SCOUT, { threadId })?.lastHandledCreateTime).toBeUndefined()

    rootAvailable = true
    await push(APP_SCOUT, {
      id: 'om_ask_again',
      threadId,
      rootId,
      createTime: '1700000000053',
      text: '@_user_1 check again'
    })
    await vi.waitFor(() =>
      expect(fake.turns[1]?.asker?.context?.[0]).toEqual({
        kind: 'earlier',
        userId: 'ou_member_sam',
        name: 'Sam',
        text: 'Investigate the deployment'
      })
    )
    expect(stateStore.findThread(APP_SCOUT, { threadId })?.lastHandledCreateTime).toBe(
      '1700000000053'
    )
  })

  it('never moves the topic watermark backward on out-of-order mentions', async () => {
    const ooo = (id: string, createTime: string, senderId: string, text: string, root = false) =>
      historyTextMsg({
        id,
        threadId: 'omt_ooo',
        ...(root ? {} : { rootId: 'om_ooo_root' }),
        createTime,
        senderId,
        senderType: 'user',
        text
      })
    const msgs = [
      ooo('om_ooo_root', '1700000000050', 'ou_member_sam', 'Topic root', true),
      ooo('om_ooo_100', '1700000000100', 'ou_owner_ada', '@_user_1 earlier mention'),
      ooo('om_ooo_150', '1700000000150', 'ou_member_sam', 'Between 100 and 200'),
      ooo('om_ooo_200', '1700000000200', 'ou_owner_ada', '@_user_1 newer mention')
    ]
    const { stateStore, fake, push } = await createHarness({ threadMessages: { omt_ooo: msgs } })

    // Arrive newer (200) first, then older (100) out of order.
    await push(APP_SCOUT, {
      id: 'om_ooo_200',
      threadId: 'omt_ooo',
      rootId: 'om_ooo_root',
      createTime: '1700000000200',
      text: '@_user_1 newer mention'
    })
    await vi.waitFor(() => expect(fake.turns).toHaveLength(1))
    expect(stateStore.findThread(APP_SCOUT, { threadId: 'omt_ooo' })?.lastHandledCreateTime).toBe(
      '1700000000200'
    )

    await push(APP_SCOUT, {
      id: 'om_ooo_100',
      threadId: 'omt_ooo',
      rootId: 'om_ooo_root',
      createTime: '1700000000100',
      text: '@_user_1 earlier mention'
    })
    await vi.waitFor(() => expect(fake.turns).toHaveLength(2))
    expect(stateStore.findThread(APP_SCOUT, { threadId: 'omt_ooo' })?.lastHandledCreateTime).toBe(
      '1700000000200'
    )

    msgs.push(
      ooo('om_ooo_250', '1700000000250', 'ou_member_sam', 'After 200 only'),
      ooo('om_ooo_300', '1700000000300', 'ou_owner_ada', '@_user_1 latest')
    )
    await push(APP_SCOUT, {
      id: 'om_ooo_300',
      threadId: 'omt_ooo',
      rootId: 'om_ooo_root',
      createTime: '1700000000300',
      text: '@_user_1 latest'
    })
    await vi.waitFor(() => expect(fake.turns).toHaveLength(3))
    expect(fake.turns[2]!.asker?.context).toEqual([
      { kind: 'earlier', userId: 'ou_member_sam', name: 'Sam', text: 'After 200 only' }
    ])
  })

  it('keeps topic history readable while ignoring unmentioned follow-ups, isolates multi-bot identities, and revokes queued turns when toggled on', async () => {
    const threadId = 'omt_gate'
    const rootId = 'om_gate_root'
    const msgs = [
      historyTextMsg({
        id: rootId,
        threadId,
        createTime: '1700000001000',
        senderId: 'ou_owner_ada',
        senderType: 'user',
        text: '@_user_1 start investigating'
      })
    ]
    const { server, bots, fake, push } = await createHarness({
      threadMessages: { [threadId]: msgs }
    })
    bots[1]!.larkApps = [
      { appId: APP_PIP, region: 'lark', botName: 'Pip', ownerOpenId: 'ou_owner_ada' }
    ]

    // Both Scout and Pip join the topic initially.
    await push(APP_SCOUT, {
      id: rootId,
      threadId,
      createTime: '1700000001000',
      text: '@_user_1 start investigating'
    })
    await push(APP_PIP, {
      id: 'om_pip_join',
      threadId,
      rootId,
      createTime: '1700000001100',
      text: '@_user_1 join too',
      botOpenId: 'ou_bot_pip',
      botName: 'Pip'
    })
    await vi.waitFor(() => expect(fake.turns).toHaveLength(2))

    // Enable requireMentionInGroupTopics on Scout only; Pip stays default OFF.
    bots[0]!.larkApps = [
      {
        appId: APP_SCOUT,
        region: 'lark',
        botName: 'Scout',
        ownerOpenId: 'ou_owner_ada',
        requireMentionInGroupTopics: true
      }
    ]

    const pushUnmentioned = (
      appId: string,
      id: string,
      createTime: string,
      text: string,
      mentions: { key: string; id: { open_id: string }; name: string }[] = [],
      senderOpenId = 'ou_member_sam'
    ) =>
      server.pushEvent(appId, 'im.message.receive_v1', {
        sender: { sender_id: { open_id: senderOpenId }, sender_type: 'user' },
        message: {
          message_id: id,
          chat_id: 'oc_topic_grp',
          chat_type: 'group',
          thread_id: threadId,
          root_id: rootId,
          parent_id: rootId,
          create_time: createTime,
          message_type: 'text',
          content: JSON.stringify({ text }),
          mentions
        }
      })

    // Unmentioned follow-up, plain-text "@Scout", and "@Pip" are all ignored by Scout while recorded in topic history.
    msgs.push(
      historyTextMsg({
        id: 'om_gate_plain',
        threadId,
        rootId,
        createTime: '1700000002000',
        senderId: 'ou_member_sam',
        senderType: 'user',
        text: 'Latency jumped on eu-west-1'
      }),
      historyTextMsg({
        id: 'om_gate_fake_name',
        threadId,
        rootId,
        createTime: '1700000002100',
        senderId: 'ou_owner_ada',
        senderType: 'user',
        text: '@Scout check later (plain text)'
      }),
      historyTextMsg({
        id: 'om_gate_for_pip',
        threadId,
        rootId,
        createTime: '1700000002200',
        senderId: 'ou_owner_ada',
        senderType: 'user',
        text: '@_user_1 check db'
      })
    )
    await pushUnmentioned(
      APP_SCOUT,
      'om_gate_plain',
      '1700000002000',
      'Latency jumped on eu-west-1'
    )
    await pushUnmentioned(
      APP_SCOUT,
      'om_gate_fake_name',
      '1700000002100',
      '@Scout check later (plain text)',
      [],
      'ou_owner_ada'
    )
    await pushUnmentioned(
      APP_SCOUT,
      'om_gate_for_pip',
      '1700000002200',
      '@_user_1 check db',
      [{ key: '@_user_1', id: { open_id: 'ou_scout_sees_pip' }, name: 'Pip' }],
      'ou_owner_ada'
    )
    // Pip still receives its own structured mention.
    await push(APP_PIP, {
      id: 'om_gate_for_pip_at_pip',
      threadId,
      rootId,
      createTime: '1700000002200',
      text: '@_user_1 check db',
      botOpenId: 'ou_bot_pip',
      botName: 'Pip'
    })
    await vi.waitFor(() => expect(fake.turns).toHaveLength(3))
    expect(fake.turns.filter((t) => t.externalId.startsWith(APP_SCOUT))).toHaveLength(1)

    // Next structured @Scout mention wakes Scout with all intermediate unmentioned messages read via im:message.group_msg.
    msgs.push(
      historyTextMsg({
        id: 'om_gate_real_mention',
        threadId,
        rootId,
        createTime: '1700000003000',
        senderId: 'ou_owner_ada',
        senderType: 'user',
        text: '@_user_1 summarize the updates'
      })
    )
    await push(APP_SCOUT, {
      id: 'om_gate_real_mention',
      threadId,
      rootId,
      createTime: '1700000003000',
      text: '@_user_1 summarize the updates'
    })
    await vi.waitFor(() =>
      expect(fake.turns.filter((t) => t.externalId.startsWith(APP_SCOUT))).toHaveLength(2)
    )
    const scoutFollowup = fake.turns.filter((t) => t.externalId.startsWith(APP_SCOUT))[1]!
    expect(scoutFollowup.prompt).toBe('summarize the updates')
    expect(scoutFollowup.asker?.context).toEqual([
      {
        kind: 'earlier',
        userId: 'ou_member_sam',
        name: 'Sam',
        text: 'Latency jumped on eu-west-1'
      },
      {
        kind: 'earlier',
        userId: 'ou_owner_ada',
        name: 'Ada',
        text: '@Scout check later (plain text)'
      },
      { kind: 'earlier', userId: 'ou_owner_ada', name: 'Ada', text: '@_user_1 check db' }
    ])

    // Mid-queue revocation: turning the switch ON while an unmentioned follow-up is queued cancels it before calling the model.
    bots[0]!.larkApps = [
      { appId: APP_SCOUT, region: 'lark', botName: 'Scout', ownerOpenId: 'ou_owner_ada' }
    ]
    const releaseHistory = Promise.withResolvers<void>()
    const origList = LarkRestClient.prototype.listMessages
    let blockedOnce = false
    vi.spyOn(LarkRestClient.prototype, 'listMessages').mockImplementation(async function (
      this: LarkRestClient,
      input
    ) {
      if (!blockedOnce && input.containerId === threadId) {
        blockedOnce = true
        await releaseHistory.promise
      }
      return origList.call(this, input)
    })
    const queued = pushUnmentioned(
      APP_SCOUT,
      'om_gate_queued',
      '1700000004000',
      'queued while switch was off',
      [],
      'ou_owner_ada'
    )
    await vi.waitFor(() => expect(blockedOnce).toBe(true))
    bots[0]!.larkApps = [
      {
        appId: APP_SCOUT,
        region: 'lark',
        botName: 'Scout',
        ownerOpenId: 'ou_owner_ada',
        requireMentionInGroupTopics: true
      }
    ]
    releaseHistory.resolve()
    await queued
    // Confirm the queued turn never invoked the model by sending a subsequent structured mention.
    await push(APP_SCOUT, {
      id: 'om_gate_after_cancel',
      threadId,
      rootId,
      createTime: '1700000005000',
      text: '@_user_1 confirm alive'
    })
    await vi.waitFor(() =>
      expect(fake.turns.filter((t) => t.externalId.startsWith(APP_SCOUT))).toHaveLength(3)
    )
    expect(fake.turns.map((t) => t.deliveryId)).not.toContain('om_gate_queued')
  })
})
