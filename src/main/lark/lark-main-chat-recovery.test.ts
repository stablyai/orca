// Authorization, quota/budget bounds, and arrival-order guarantees for main_chat parentId recovery.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { makeTestBot } from './__tests__/lark-test-bot'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type { FakeLarkAppConfig } from './__tests__/fake-lark-http-types'
import { FakeLarkServer } from './__tests__/fake-lark-server'
import { LarkHostService } from './lark-host-service'
import { createParentLookupBudget } from './lark-main-chat-recovery-state'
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
      receipts: { known: () => false },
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

    // Release A's dispatch -> B runs strictly AFTER A!
    convADispatchHold.resolve()
    await vi.waitFor(() => expect(order).toContain('om_race_B'))
    expect(order.indexOf('om_race_A')).toBeLessThan(order.indexOf('om_race_B'))
  })

  it('isolates parent-lookup budget per chat so noisy group traffic does not drop an authorized follow-up in another group', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const chat2 = 'oc_grp_isolated_2'
    const clock = 1_700_000_020_000
    const inst = await bootHost({ now: () => clock })

    // Seed main_chat thread in CHAT_ID and a separate main_chat thread in chat2 (quoting om_earlier_2).
    await pushGroup('om_g1_open', '@_user_1 start in group 1')
    await pushGroup(
      'om_g2_open',
      '@_user_1 start in group 2',
      { parent_id: 'om_earlier_2', root_id: 'om_earlier_2' },
      true,
      'ou_owner',
      chat2
    )
    await vi.waitFor(() => expect(inst.deliveries).toHaveLength(2))
    await inst.host.stateStore.flush()

    appConfig!.messagesById!['om_g2_unpersisted_preview'] = [
      {
        message_id: 'om_g2_unpersisted_preview',
        chat_id: chat2,
        parent_id: 'om_g2_open',
        root_id: 'om_earlier_2',
        msg_type: 'interactive',
        sender: { id: APP_ID, sender_type: 'app' },
        body: { content: JSON.stringify({ title: 'Group 2 preview' }) }
      }
    ]

    // Exhaust Group 1's 10-lookup budget with 12 distinct unseen human replies.
    for (let i = 0; i < 12; i += 1) {
      await pushGroup(
        `om_g1_noise_${i}`,
        `group 1 noise ${i}`,
        { parent_id: `om_g1_unseen_${i}`, root_id: 'om_earlier' },
        false,
        'ou_owner',
        CHAT_ID
      )
    }
    await pushGroup('om_g1_sync', '@_user_1 sync group 1')
    await vi.waitFor(() => expect(inst.deliveries).toHaveLength(3))
    expect(
      server!.getMessageRequests.filter((r) => r.messageId.startsWith('om_g1_unseen_'))
    ).toHaveLength(10)

    // Authorized follow-up in Group 2 referencing unpersisted preview MUST still recover and route!
    await pushGroup(
      'om_g2_follow_after_g1_burst',
      'continue group 2',
      { parent_id: 'om_g2_unpersisted_preview', root_id: 'om_earlier_2' },
      false,
      'ou_owner',
      chat2
    )
    await vi.waitFor(() =>
      expect(inst.deliveries.some((d) => d.deliveryId === 'om_g2_follow_after_g1_burst')).toBe(true)
    )
    expect(inst.deliveries.find((d) => d.deliveryId === 'om_g2_follow_after_g1_burst')).toEqual({
      kind: 'send',
      externalId: `${APP_ID}:om_g2_open`,
      deliveryId: 'om_g2_follow_after_g1_burst'
    })
  })

  it('bounds tenant token wait by caller timeoutMs without aborting shared token fetch or firing late getMessage', async () => {
    const tokenRelease = Promise.withResolvers<Response>()
    let tokenFetches = 0
    let getMessageFetches = 0
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input)
      if (url.includes('/tenant_access_token/internal')) {
        tokenFetches += 1
        return tokenRelease.promise
      }
      getMessageFetches += 1
      return new Response(JSON.stringify({ code: 0, data: { items: [] } }), { status: 200 })
    }

    const client = new LarkRestClient({
      appId: APP_ID,
      appSecret: 'sec_rec',
      region: 'feishu',
      baseUrl: server!.baseUrl,
      fetchImpl,
      timeoutMs: 15_000
    })

    // Caller passes a short 50ms budget; must reject promptly while token fetch stays stalled.
    await expect(
      client.getMessage('om_slow_tok_parent', { maxRateLimitRetries: 0, timeoutMs: 50 })
    ).rejects.toThrow(/timed out/i)
    expect(tokenFetches).toBe(1)
    expect(getMessageFetches).toBe(0)

    // Shared token fetch was NOT aborted: resolving it fills tokenCache without starting the timed-out getMessage.
    tokenRelease.resolve(
      new Response(
        JSON.stringify({ code: 0, tenant_access_token: 't-shared-cached', expire: 7200 }),
        { status: 200 }
      )
    )
    const cachedToken = await client.getTenantAccessToken()
    expect(cachedToken).toBe('t-shared-cached')
    expect(tokenFetches).toBe(1)
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(getMessageFetches).toBe(0)

    // Deterministic shared deadline: if token acquisition consumes the entire timeoutMs budget, getMessage is skipped.
    let clock = 1_700_000_030_000
    let lateGetFetches = 0
    const spentClient = new LarkRestClient({
      appId: APP_ID,
      appSecret: 'sec_rec',
      region: 'feishu',
      baseUrl: server!.baseUrl,
      now: () => clock,
      fetchImpl: async (input) => {
        if (String(input).includes('/tenant_access_token/internal')) {
          clock += 50
          return new Response(
            JSON.stringify({ code: 0, tenant_access_token: 't-spent', expire: 7200 }),
            { status: 200 }
          )
        }
        lateGetFetches += 1
        return new Response(JSON.stringify({ code: 0, data: { items: [] } }), { status: 200 })
      },
      timeoutMs: 15_000
    })
    await expect(
      spentClient.getMessage('om_budget_spent', { maxRateLimitRetries: 0, timeoutMs: 50 })
    ).rejects.toThrow(/timed out/i)
    expect(lateGetFetches).toBe(0)
  })

  it('holds unbound replies to an opening main_chat status card until onOpened records its ID, preserving order without blocking other chats', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const otherChatId = 'oc_grp_open_other'
    const order: string[] = []
    const inst = await bootHost({
      onSend: (deliveryId) => {
        order.push(deliveryId)
      }
    })

    // Seed an existing conversation in another chat to verify cross-group non-blocking.
    await pushGroup('om_other_seed', '@_user_1 seed other', {}, true, 'ou_owner', otherChatId)
    await vi.waitFor(() => expect(inst.deliveries).toHaveLength(1))
    inst.host.stateStore.recordThreadReplyMessage(APP_ID, 'om_other_seed', 'om_other_seed_card')
    await inst.host.stateStore.flush()
    order.length = 0

    // Hold returning M1's status-card replyMessage response AFTER FakeLarkServer already created it.
    const openingCardCreated = Promise.withResolvers<string>()
    const openingReplyRelease = Promise.withResolvers<void>()
    const realReply = LarkRestClient.prototype.replyMessage
    vi.spyOn(LarkRestClient.prototype, 'replyMessage').mockImplementation(async function (
      this: LarkRestClient,
      input
    ) {
      const res = await realReply.call(this, input)
      if (input.messageId === 'om_open_race_1') {
        openingCardCreated.resolve(res.messageId)
        await openingReplyRelease.promise
      }
      return res
    })

    const getsBefore = server!.getMessageRequests.length
    // M1 quotes om_earlier so Feishu sets follow-ups' root_id=om_earlier (NOT om_open_race_1).
    await pushGroup('om_open_race_1', '@_user_1 start main chat turn', {
      parent_id: 'om_earlier',
      root_id: 'om_earlier'
    })
    const statusCardId = await openingCardCreated.promise

    // User immediately replies twice to the visible status card BEFORE M1's HTTP response returns!
    await pushGroup(
      'om_follow_opening_1',
      'first immediate follow-up',
      { parent_id: statusCardId, root_id: 'om_earlier' },
      false
    )
    await pushGroup(
      'om_follow_opening_2',
      'second immediate follow-up',
      { parent_id: statusCardId, root_id: 'om_earlier' },
      false
    )

    // Meanwhile, another chat MUST NOT be blocked by M1's in-flight opening!
    await pushGroup(
      'om_other_chat_during_open',
      'other chat unaffected',
      { parent_id: 'om_other_seed_card' },
      false,
      'ou_owner',
      otherChatId
    )
    await vi.waitFor(() => expect(order).toContain('om_other_chat_during_open'))

    // Now release M1's replyMessage HTTP response -> onOpened records statusCardId -> M2 & M3 bind cleanly in order!
    openingReplyRelease.resolve()
    await vi.waitFor(() => expect(order).toContain('om_follow_opening_2'))
    expect(order.filter((id) => id !== 'om_other_chat_during_open')).toEqual([
      'om_open_race_1',
      'om_follow_opening_1',
      'om_follow_opening_2'
    ])
    // Resolved locally via onOpened with ZERO getMessage API calls for the opening status card!
    expect(
      server!.getMessageRequests.slice(getsBefore).filter((r) => r.messageId === statusCardId)
    ).toEqual([])
  })

  it('recovers unpersisted parentId belonging to conversation B even when root_id points to stored conversation A', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const inst = await bootHost()

    // Seed two stored main_chat conversations in CHAT_ID: A (rootMessageId=om_conv_A) and B (rootMessageId=om_conv_B).
    inst.host.stateStore.upsertThread({
      appId: APP_ID,
      threadId: 'om_conv_A',
      rootMessageId: 'om_conv_A',
      chatId: CHAT_ID,
      botId: 'bot-recovery',
      replyMode: 'main_chat'
    })
    inst.host.stateStore.upsertThread({
      appId: APP_ID,
      threadId: 'om_conv_B',
      rootMessageId: 'om_conv_B',
      chatId: CHAT_ID,
      botId: 'bot-recovery',
      replyMode: 'main_chat'
    })
    await inst.host.stateStore.flush()

    // B's preview card P was sent replying to om_conv_B (while quoting A propagated root_id=om_conv_A),
    // and P's replyMessageId binding did not survive restart.
    appConfig!.messagesById!['om_preview_B'] = [
      {
        message_id: 'om_preview_B',
        chat_id: CHAT_ID,
        parent_id: 'om_conv_B',
        root_id: 'om_conv_A',
        msg_type: 'interactive',
        sender: { id: APP_ID, sender_type: 'app' },
        body: { content: JSON.stringify({ title: 'B preview' }) }
      }
    ]
    appConfig!.messagesById!['om_human_on_A'] = [
      {
        message_id: 'om_human_on_A',
        chat_id: CHAT_ID,
        parent_id: 'om_conv_A',
        root_id: 'om_conv_A',
        msg_type: 'text',
        sender: { id: 'ou_owner', sender_type: 'user' },
        body: { content: JSON.stringify({ text: 'Human comment in A' }) }
      }
    ]

    // Follow-up referencing parent_id=om_preview_B and root_id=om_conv_A MUST recover P and route to B, NOT A!
    await pushGroup(
      'om_follow_B_via_root_A',
      'continue conversation B',
      { parent_id: 'om_preview_B', root_id: 'om_conv_A' },
      false
    )
    await vi.waitFor(() => expect(inst.deliveries).toHaveLength(1))
    expect(inst.deliveries[0]).toEqual({
      kind: 'start',
      externalId: `${APP_ID}:om_conv_B`,
      deliveryId: 'om_follow_B_via_root_A'
    })

    // Direct reply to A's opening message (exact threadId match on parent_id) needs ZERO getMessage calls.
    const getsAfterB = server!.getMessageRequests.length
    await pushGroup(
      'om_direct_reply_A',
      'reply directly to A',
      { parent_id: 'om_conv_A', root_id: 'om_conv_A' },
      false
    )
    await vi.waitFor(() => expect(inst.deliveries).toHaveLength(2))
    expect(inst.deliveries[1]).toEqual({
      kind: 'start',
      externalId: `${APP_ID}:om_conv_A`,
      deliveryId: 'om_direct_reply_A'
    })
    expect(server!.getMessageRequests.slice(getsAfterB)).toEqual([])

    // Reply to a non-own human message under root_id=om_conv_A still falls back to A after inspecting parent.
    await pushGroup(
      'om_human_fallback_A',
      'continue A via human comment',
      { parent_id: 'om_human_on_A', root_id: 'om_conv_A' },
      false
    )
    await vi.waitFor(() => expect(inst.deliveries).toHaveLength(3))
    expect(inst.deliveries[2]).toEqual({
      kind: 'send',
      externalId: `${APP_ID}:om_conv_A`,
      deliveryId: 'om_human_fallback_A'
    })
  })

  it('never evicts live per-chat lookup buckets at cap and reclaims expired buckets after window', () => {
    let clock = 1_700_000_040_000
    const consume = createParentLookupBudget(() => clock)

    // Exhaust app_1 / chat_1's 10-lookup window.
    for (let i = 0; i < 10; i += 1) {
      expect(consume('app_1', 'chat_1')).toBe(true)
    }
    expect(consume('app_1', 'chat_1')).toBe(false)

    // Fill the remaining 499 live chat bucket slots across other apps (each within its 50/60s app limit).
    let filled = 0
    for (let a = 2; a <= 12 && filled < 499; a += 1) {
      for (let c = 0; c < 50 && filled < 499; c += 1) {
        expect(consume(`app_${a}`, `chat_${c}`)).toBe(true)
        filled += 1
      }
    }

    // At 500 live buckets: a 501st unseen chat fails closed instead of evicting app_1/chat_1.
    expect(consume('app_overflow', 'chat_501')).toBe(false)
    // Live bucket for app_1/chat_1 MUST remain intact (still blocked at 10/10, never reset!).
    expect(consume('app_1', 'chat_1')).toBe(false)
    // app_2 hit its 50/60s app cap, while app_11 (49/50 app, 1/10 chat) still uses its live bucket at 500 cap.
    expect(consume('app_2', 'chat_0')).toBe(false)
    expect(consume('app_11', 'chat_0')).toBe(true)

    // Advance past 60s window -> expired buckets are swept so both new and prior chats recover.
    clock += 61_000
    expect(consume('app_overflow', 'chat_501')).toBe(true)
    expect(consume('app_1', 'chat_1')).toBe(true)
  })
})
