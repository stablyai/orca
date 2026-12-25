// Authorization, quota/budget bounds, and arrival-order guarantees for main_chat parentId recovery.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { makeTestBot } from '../bots/bot.test-fixture'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type { FakeLarkAppConfig } from './__tests__/fake-lark-http-types'
import { FakeLarkServer } from './__tests__/fake-lark-server'
import { LarkHostService } from './lark-host-service'
import { LarkRestClient } from './lark-rest-client'

const APP_ID = 'cli_a1b2c3d4e5f60903'
const BOT_OPEN_ID = 'ou_bot_recovery'
const CHAT_ID = 'oc_grp_recovery'
const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')

describe('Lark main_chat parent recovery authorization, lookup budget, and ordering', () => {
  let dir = ''
  let server: FakeLarkServer | null = null
  let appConfig: FakeLarkAppConfig | null = null
  let service: LarkHostService | null = null
  let previousSecretStore: PropertyDescriptor | undefined

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'lark-main-chat-recovery-'))
    previousSecretStore = Object.getOwnPropertyDescriptor(globalThis, SECRET_STORE_SLOT)
    setSecretStore({
      isEncryptionAvailable: () => false,
      describeProtectionGap: () => null,
      encryptString: () => {
        throw new Error('unused')
      },
      decryptString: () => {
        throw new Error('unused')
      }
    })
    server = new FakeLarkServer()
    appConfig = {
      appId: APP_ID,
      appSecret: 'sec_rec',
      botOpenId: BOT_OPEN_ID,
      botName: 'RecoveryBot',
      messagesById: {
        om_earlier: [
          {
            message_id: 'om_earlier',
            chat_id: CHAT_ID,
            msg_type: 'text',
            sender: { id: 'ou_owner', sender_type: 'user' },
            body: { content: JSON.stringify({ text: 'Earlier post' }) }
          }
        ]
      }
    }
    server.registerApp(appConfig)
    await server.start()
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    Object.defineProperty(
      globalThis,
      SECRET_STORE_SLOT,
      previousSecretStore ?? { value: undefined, writable: true, configurable: true }
    )
    if (service) {
      service.stop()
      await service.stateStore.flush()
      service = null
    }
    if (server) {
      await server.close()
      server = null
    }
    rmSync(dir, { recursive: true, force: true })
  })

  async function bootHost(options?: {
    botPaused?: boolean
    now?: () => number
    onSend?: (deliveryId: string, externalId: string) => Promise<void> | void
  }) {
    const bot = makeTestBot({
      id: 'bot-recovery',
      name: 'RecoveryBot',
      paused: options?.botPaused ?? false,
      larkGroupReplyMode: 'main_chat',
      members: [
        {
          id: CHAT_ID,
          name: 'Recovery Group',
          kind: 'group',
          source: 'lark',
          workspaceId: APP_ID
        }
      ]
    })
    const linked = new Set<string>()
    const deliveries: { kind: 'start' | 'send'; externalId: string; deliveryId: string }[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test seam for delivery ordering capture.
    const seam = {
      watch: () => () => {},
      linkedChat: (key: { externalId: string }) =>
        linked.has(key.externalId) ? { sessionId: `sess_${key.externalId}` } : null,
      start: async (_host: unknown, key: { externalId: string }, deliveryId: string) => {
        linked.add(key.externalId)
        deliveries.push({ kind: 'start', externalId: key.externalId, deliveryId })
        await options?.onSend?.(deliveryId, key.externalId)
        return { conversation: key, initial: { outcome: 'accepted' as const } }
      },
      send: async (_host: unknown, key: { externalId: string }, deliveryId: string) => {
        deliveries.push({ kind: 'send', externalId: key.externalId, deliveryId })
        await options?.onSend?.(deliveryId, key.externalId)
        return { outcome: 'accepted' as const }
      }
    } as unknown as ExternalConversationSeam

    const host = new LarkHostService({
      userDataPath: dir,
      domainOverride: server!.baseUrl,
      seam: () => seam,
      host: () => ({}),
      getBots: () => [bot],
      isEnabled: () => true,
      ...(options?.now ? { now: options.now } : {})
    })
    service = host
    await host.credentialStore.saveApp({
      botId: bot.id,
      appId: APP_ID,
      appSecret: 'sec_rec',
      region: 'feishu',
      botOpenId: BOT_OPEN_ID,
      botName: 'RecoveryBot',
      ownerOpenId: 'ou_owner'
    })
    await host.start()
    await server!.waitForClient(APP_ID)
    return { host, deliveries }
  }

  function pushGroup(
    messageId: string,
    text: string,
    extra: Record<string, unknown> = {},
    mention = true,
    senderOpenId = 'ou_owner',
    chatId = CHAT_ID
  ) {
    return server!.pushEvent(APP_ID, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: senderOpenId }, sender_type: 'user' },
      message: {
        message_id: messageId,
        chat_id: chatId,
        chat_type: 'group',
        message_type: 'text',
        content: JSON.stringify({ text }),
        ...(mention
          ? { mentions: [{ key: '@_user_1', id: { open_id: BOT_OPEN_ID }, name: 'RecoveryBot' }] }
          : {}),
        ...extra
      }
    })
  }

  it('skips getMessage parent recovery for unauthorized, paused, addressed-to-other, quota-paused, and over-budget bursts', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    let clock = 1_700_000_010_000
    const inst = await bootHost({ now: () => clock })

    await pushGroup('om_auth_root', '@_user_1 seed main_chat thread')
    await vi.waitFor(() => expect(inst.deliveries).toHaveLength(1))
    await inst.host.stateStore.flush()

    // 1. Unauthorized group user (not owner, not individual member, no @mention) MUST NOT call getMessage.
    const gets0 = server!.getMessageRequests.length
    await pushGroup(
      'om_unauth_reply',
      'stranger replying',
      { parent_id: 'om_unknown_unauth', root_id: 'om_earlier' },
      false,
      'ou_stranger'
    )
    // 2. Owner replying while @mentioning someone else (addressedToOther) MUST NOT call getMessage.
    await pushGroup(
      'om_other_mention',
      '@_user_2 hey colleague',
      {
        parent_id: 'om_unknown_other',
        root_id: 'om_earlier',
        mentions: [{ key: '@_user_2', id: { open_id: 'ou_colleague' }, name: 'Colleague' }]
      },
      false,
      'ou_owner'
    )
    await pushGroup('om_sync_marker_1', '@_user_1 sync marker')
    await vi.waitFor(() => expect(inst.deliveries).toHaveLength(2))
    expect(server!.getMessageRequests.slice(gets0)).toEqual([])

    // 3. Quota pause active -> owner reply to unknown parent MUST NOT call getMessage.
    const quotaSpy = vi
      .spyOn(inst.host.getRestClient(APP_ID)!, 'quotaPause')
      .mockReturnValue(30_000)
    await pushGroup(
      'om_quota_paused_reply',
      'owner during quota pause',
      { parent_id: 'om_unknown_quota', root_id: 'om_earlier' },
      false,
      'ou_owner'
    )
    await pushGroup('om_sync_marker_2', '@_user_1 sync marker 2')
    await vi.waitFor(() => expect(inst.deliveries).toHaveLength(3))
    expect(server!.getMessageRequests.slice(gets0)).toEqual([])
    quotaSpy.mockRestore()

    // 4. Aggregate per-app lookup budget caps burst of distinct unseen parentIds within 60s window.
    for (let i = 0; i < 14; i += 1) {
      await pushGroup(
        `om_burst_${i}`,
        `burst reply ${i}`,
        { parent_id: `om_unseen_burst_${i}`, root_id: 'om_earlier' },
        false,
        'ou_owner'
      )
    }
    await pushGroup('om_sync_marker_3', '@_user_1 sync marker 3')
    await vi.waitFor(() => expect(inst.deliveries).toHaveLength(4))
    const burstCalls = server!.getMessageRequests.filter((r) =>
      r.messageId.startsWith('om_unseen_burst_')
    )
    expect(burstCalls).toHaveLength(10)

    // Advance clock past 60s window -> budget refills and a new lookup runs.
    clock += 61_000
    await pushGroup(
      'om_after_window',
      'after window',
      { parent_id: 'om_unseen_after_window', root_id: 'om_earlier' },
      false,
      'ou_owner'
    )
    await vi.waitFor(() =>
      expect(server!.getMessageRequests.some((r) => r.messageId === 'om_unseen_after_window')).toBe(
        true
      )
    )

    // 5. Paused bot -> owner reply to unknown parent MUST NOT call getMessage.
    inst.host.stop()
    await inst.host.stateStore.flush()
    service = null
    const pausedInst = await bootHost({ botPaused: true })
    const getsPaused = server!.getMessageRequests.length
    await pausedInst.host.router.handleMessage({
      appId: APP_ID,
      messageId: 'om_paused_reply',
      chatId: CHAT_ID,
      chatType: 'group',
      msgType: 'text',
      content: JSON.stringify({ text: 'owner while paused' }),
      parentId: 'om_unknown_paused',
      rootId: 'om_earlier',
      senderOpenId: 'ou_owner',
      senderType: 'user',
      mentions: []
    })
    expect(server!.getMessageRequests.slice(getsPaused)).toEqual([])
  })

  it('preserves arrival order when an unpersisted parent lookup races a known-binding reply without blocking other chats or unrelated conversation dispatch', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const otherChatId = 'oc_grp_other'
    const order: string[] = []
    const convADispatchHold = Promise.withResolvers<void>()
    const convADispatchEntered = Promise.withResolvers<void>()
    const inst = await bootHost({
      onSend: (deliveryId) => {
        order.push(deliveryId)
      }
    })
    const realDispatch = inst.host.bridge.dispatchInbound.bind(inst.host.bridge)
    vi.spyOn(inst.host.bridge, 'dispatchInbound').mockImplementation(async (routed) => {
      if (routed.event.messageId === 'om_race_A') {
        convADispatchEntered.resolve()
        await convADispatchHold.promise
      }
      return realDispatch(routed)
    })

    await pushGroup('om_conv1', '@_user_1 start conv 1', {
      root_id: 'om_earlier',
      parent_id: 'om_earlier'
    })
    await pushGroup('om_conv2', '@_user_1 start conv 2')
    await pushGroup(
      'om_other_chat_open',
      '@_user_1 start other chat',
      {},
      true,
      'ou_owner',
      otherChatId
    )
    await vi.waitFor(() => expect(inst.deliveries).toHaveLength(3))

    inst.host.stateStore.recordThreadReplyMessage(APP_ID, 'om_conv1', 'om_known_card_1')
    inst.host.stateStore.recordThreadReplyMessage(APP_ID, 'om_conv2', 'om_known_card_2')
    inst.host.stateStore.recordThreadReplyMessage(
      APP_ID,
      'om_other_chat_open',
      'om_other_chat_card'
    )
    await inst.host.stateStore.flush()
    order.length = 0

    appConfig!.messagesById!['om_unpersisted_card_1'] = [
      {
        message_id: 'om_unpersisted_card_1',
        chat_id: CHAT_ID,
        parent_id: 'om_conv1',
        root_id: 'om_earlier',
        msg_type: 'interactive',
        sender: { id: APP_ID, sender_type: 'app' },
        body: { content: JSON.stringify({ title: 'Unpersisted preview' }) }
      }
    ]

    const lookupStarted = Promise.withResolvers<void>()
    const lookupRelease = Promise.withResolvers<void>()
    const realGetMessage = LarkRestClient.prototype.getMessage
    vi.spyOn(LarkRestClient.prototype, 'getMessage').mockImplementation(async function (
      this: LarkRestClient,
      messageId,
      opts
    ) {
      if (messageId === 'om_unpersisted_card_1') {
        lookupStarted.resolve()
        await lookupRelease.promise
      }
      return realGetMessage.call(this, messageId, opts)
    })

    // A arrives FIRST (needs getMessage recovery for conv1).
    await pushGroup(
      'om_race_A',
      'first follow-up on unpersisted preview',
      { parent_id: 'om_unpersisted_card_1', root_id: 'om_earlier' },
      false
    )
    await lookupStarted.promise

    // D arrives in OTHER chat while A's getMessage is blocked -> MUST NOT be blocked by A!
    await pushGroup(
      'om_other_chat_D',
      'reply in another group',
      { parent_id: 'om_other_chat_card' },
      false,
      'ou_owner',
      otherChatId
    )
    await vi.waitFor(() => expect(order).toContain('om_other_chat_D'))

    // B arrives SECOND in SAME conv1 (known card) while A's getMessage is still held.
    await pushGroup(
      'om_race_B',
      'second follow-up on known card',
      { parent_id: 'om_known_card_1', root_id: 'om_earlier' },
      false
    )
    // C arrives in UNRELATED conv2 in SAME chat while A's getMessage is still held.
    await pushGroup('om_unrelated_C', 'follow-up in conv2', { parent_id: 'om_known_card_2' }, false)

    // Release A's getMessage lookup.
    lookupRelease.resolve()
    // A enters dispatch (held on convADispatchHold). Unrelated conv2 (C) MUST NOT wait for A's dispatch!
    await convADispatchEntered.promise
    await vi.waitFor(() => expect(order).toContain('om_unrelated_C'))
    // Meanwhile, same-conversation B MUST still be queued behind A!
    expect(order).not.toContain('om_race_B')

    convADispatchHold.resolve()
    await vi.waitFor(() => expect(order).toContain('om_race_B'))
    expect(order.indexOf('om_race_A')).toBeLessThan(order.indexOf('om_race_B'))
  })
})
