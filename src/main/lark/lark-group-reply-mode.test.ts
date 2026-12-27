// Real LarkHostService + FakeLarkServer tests for bot-level Feishu group reply mode (main_chat vs thread).
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import type { ConnectorAsker } from '../../shared/connectors/connector-cloud-contract'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { makeTestBot } from './__tests__/lark-test-bot'
import type { ConversationWatchListener } from '../external-conversations/external-conversation-events'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { FakeLarkServer, type FakeLarkAppConfig } from './__tests__/fake-lark-server'
import { makeFakeJournal } from './__tests__/fake-reply-journal'
import { resolveLarkGroupReplyMode, type LarkGroupReplyModeResolver } from './lark-group-reply-mode'
import { LarkHostService } from './lark-host-service'
import { larkConversationExternalId, larkReplyAccount } from './lark-message-text'

const APP_A = 'cli_a1b2c3d4e5f60101'
const APP_B = 'cli_a1b2c3d4e5f60102'
const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')

type RecordedDelivery = {
  kind: 'start' | 'send'
  botId?: string
  externalId: string
  deliveryId: string
  text: string
  asker?: ConnectorAsker
}

type RecordedCancel = {
  externalId: string
  turnId?: number
}

describe('Lark bot-level default group reply mode (real LarkHostService + FakeLarkServer)', () => {
  let dir = ''
  let server: FakeLarkServer | null = null
  let service: LarkHostService | null = null
  let previousSecretStore: PropertyDescriptor | undefined

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'lark-group-reply-mode-'))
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

  async function boot(options: {
    bots: Bot[]
    apps: (FakeLarkAppConfig & { botId: string; ownerOpenId: string; ownerName?: string })[]
    resolveGroupReplyMode?: LarkGroupReplyModeResolver
  }) {
    server = new FakeLarkServer()
    for (const app of options.apps) {
      server.registerApp(app)
    }
    await server.start()

    const linked = new Set<string>()
    const listeners = new Set<ConversationWatchListener>()
    const deliveries: RecordedDelivery[] = []
    const cancels: RecordedCancel[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test seam captures start/send/cancel calls.
    const seam = {
      watch: (_host: unknown, listener: ConversationWatchListener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      receipts: { known: () => false },
      linkedChat: (key: { externalId: string }) =>
        linked.has(key.externalId) ? { sessionId: `sess_${key.externalId}` } : null,
      start: async (
        _host: unknown,
        key: { externalId: string },
        deliveryId: string,
        input: { target: { botId: string }; prompt: string; asker?: ConnectorAsker },
        prepare?: () => Promise<ConnectorAsker | { outcome: 'refused' }>
      ) => {
        const prepared = prepare ? await prepare() : undefined
        const asker = prepared && !('outcome' in prepared) ? prepared : input.asker
        linked.add(key.externalId)
        deliveries.push({
          kind: 'start',
          botId: input.target.botId,
          externalId: key.externalId,
          deliveryId,
          text: input.prompt,
          asker
        })
        return { conversation: key, initial: { outcome: 'accepted' as const } }
      },
      send: async (
        _host: unknown,
        key: { externalId: string },
        deliveryId: string,
        msg: { text: string; asker?: ConnectorAsker },
        prepare?: () => Promise<ConnectorAsker | { outcome: 'refused' }>
      ) => {
        const prepared = prepare ? await prepare() : undefined
        const asker = prepared && !('outcome' in prepared) ? prepared : msg.asker
        deliveries.push({
          kind: 'send',
          externalId: key.externalId,
          deliveryId,
          text: msg.text,
          asker
        })
        return { outcome: 'accepted' as const }
      },
      cancel: async (
        _host: unknown,
        key: { externalId: string },
        _requestId: string,
        turnId?: number
      ) => {
        cancels.push({ externalId: key.externalId, turnId })
        return { outcome: 'accepted' as const }
      }
    } as unknown as ExternalConversationSeam

    const outbox = makeFakeJournal()
    const liveBots = options.bots
    service = new LarkHostService({
      userDataPath: dir,
      domainOverride: server.baseUrl,
      seam: () => seam,
      host: () => ({}),
      replyJournal: () => outbox.journal,
      resolveGroupReplyMode: options.resolveGroupReplyMode,
      getBots: () => liveBots,
      isEnabled: () => true
    })
    for (const app of options.apps) {
      await service.credentialStore.saveApp({
        botId: app.botId,
        appId: app.appId,
        appSecret: app.appSecret,
        region: 'feishu',
        botOpenId: app.botOpenId,
        botName: app.botName,
        ownerOpenId: app.ownerOpenId,
        ownerName: app.ownerName
      })
    }
    await service.start()
    for (const app of options.apps) {
      await server.waitForClient(app.appId)
    }
    return { server, service, deliveries, cancels, outbox, bots: liveBots, listeners }
  }

  function pushGroupMsg(
    srv: FakeLarkServer,
    params: {
      appId: string
      botOpenId: string
      botName: string
      chatId: string
      senderOpenId: string
      messageId: string
      text: string
      mention?: boolean
      extra?: Record<string, unknown>
    }
  ) {
    return srv.pushEvent(params.appId, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: params.senderOpenId }, sender_type: 'user' },
      message: {
        message_id: params.messageId,
        chat_id: params.chatId,
        chat_type: 'group',
        message_type: 'text',
        content: JSON.stringify({ text: params.text }),
        ...(params.mention !== false
          ? {
              mentions: [
                { key: '@_user_1', id: { open_id: params.botOpenId }, name: params.botName }
              ]
            }
          : {}),
        ...params.extra
      }
    })
  }

  it('defaults to thread, applies main_chat across regular groups for one bot while isolating other bots, pins routes, and keeps existing threads in-thread', async () => {
    const botA = makeTestBot({
      id: 'bot-alpha',
      name: 'Alpha',
      // Absent larkGroupReplyMode (legacy/new default): must default to thread.
      members: [
        { id: 'oc_grp_1', name: 'Group 1', kind: 'group', source: 'lark', workspaceId: APP_A },
        { id: 'oc_grp_2', name: 'Group 2', kind: 'group', source: 'lark', workspaceId: APP_A }
      ]
    })
    const botB = makeTestBot({
      id: 'bot-beta',
      name: 'Beta',
      larkGroupReplyMode: 'main_chat',
      members: [
        { id: 'oc_grp_1', name: 'Group 1', kind: 'group', source: 'lark', workspaceId: APP_B },
        { id: 'oc_grp_2', name: 'Group 2', kind: 'group', source: 'lark', workspaceId: APP_B }
      ]
    })
    const {
      server: srv,
      service: svc,
      deliveries,
      outbox,
      bots
    } = await boot({
      bots: [botA, botB],
      apps: [
        {
          appId: APP_A,
          appSecret: 'sec_a',
          botId: botA.id,
          botOpenId: 'ou_bot_alpha',
          botName: 'Alpha',
          ownerOpenId: 'ou_owner',
          ownerName: 'Owner'
        },
        {
          appId: APP_B,
          appSecret: 'sec_b',
          botId: botB.id,
          botOpenId: 'ou_bot_beta',
          botName: 'Beta',
          ownerOpenId: 'ou_owner',
          ownerName: 'Owner',
          threadMessages: {
            omt_human_existing: [
              {
                message_id: 'om_human_root',
                msg_type: 'text',
                create_time: '1700000000500',
                sender: { id: 'ou_owner', sender_type: 'user' },
                body: { content: JSON.stringify({ text: 'human topic starter' }) }
              }
            ]
          }
        }
      ]
    })

    // 1) Bot A (default thread) opens a thread with reply_in_thread: true.
    await pushGroupMsg(srv, {
      appId: APP_A,
      botOpenId: 'ou_bot_alpha',
      botName: 'Alpha',
      chatId: 'oc_grp_1',
      senderOpenId: 'ou_owner',
      messageId: 'om_a_grp1',
      text: '@_user_1 alpha in group 1'
    })
    await vi.waitFor(() => expect(deliveries).toHaveLength(1))
    const alphaExtId = larkConversationExternalId(APP_A, 'omt_om_a_grp1')
    expect(deliveries[0]!.externalId).toBe(alphaExtId)
    expect(
      srv.ops.find((op) => op.kind === 'reply' && op.targetId === 'om_a_grp1')?.replyInThread
    ).toBe(true)

    // 2) Bot B (main_chat) replies in main chat across two distinct regular groups with reply_in_thread: false.
    await pushGroupMsg(srv, {
      appId: APP_B,
      botOpenId: 'ou_bot_beta',
      botName: 'Beta',
      chatId: 'oc_grp_1',
      senderOpenId: 'ou_owner',
      messageId: 'om_b_grp1',
      text: '@_user_1 beta in group 1'
    })
    await vi.waitFor(() => expect(deliveries).toHaveLength(2))
    await pushGroupMsg(srv, {
      appId: APP_B,
      botOpenId: 'ou_bot_beta',
      botName: 'Beta',
      chatId: 'oc_grp_2',
      senderOpenId: 'ou_owner',
      messageId: 'om_b_grp2',
      text: '@_user_1 beta in group 2'
    })
    await vi.waitFor(() => expect(deliveries).toHaveLength(3))
    const betaGrp1ExtId = larkConversationExternalId(APP_B, 'om_b_grp1')
    const betaGrp2ExtId = larkConversationExternalId(APP_B, 'om_b_grp2')
    expect(deliveries.slice(1).map((d) => d.externalId)).toEqual([betaGrp1ExtId, betaGrp2ExtId])
    expect(
      srv.ops.find((op) => op.kind === 'reply' && op.targetId === 'om_b_grp1')?.replyInThread
    ).toBe(false)
    expect(
      srv.ops.find((op) => op.kind === 'reply' && op.targetId === 'om_b_grp2')?.replyInThread
    ).toBe(false)
    expect(svc.stateStore.findThread(APP_B, { threadId: 'om_b_grp1' })?.replyMode).toBe('main_chat')
    expect(svc.bridge.replyInThreadDisabled.size).toBe(0)

    // 3) Status card, final answer, >24KB reply.md attachment, and outbound file attachment all stay in main chat.
    outbox.rows.push({
      account: larkReplyAccount(APP_B),
      deliveryId: 'om_b_grp1',
      conversation: { source: 'lark', externalId: betaGrp1ExtId },
      sessionId: 'sess_beta_grp1',
      epoch: 'ep_1',
      messageId: 'm_b_1',
      queued: false,
      fill: {
        outcome: 'answered',
        answerDeliveryId: 'om_b_grp1',
        prose: 'M'.repeat(26_000),
        tookMs: 800,
        filledAt: 1_700_000_001_000
      }
    })
    svc.repliesFilled()
    await vi.waitFor(() => expect(outbox.rows).toHaveLength(0))
    const grp1Replies = srv.ops.filter((op) => op.kind === 'reply' && op.targetId === 'om_b_grp1')
    // Initial status card + summary card + reply.md file attachment.
    expect(grp1Replies.some((op) => op.msgType === 'file')).toBe(true)
    expect(grp1Replies.every((op) => op.replyInThread === false)).toBe(true)

    const reportPath = join(dir, 'summary.txt')
    writeFileSync(reportPath, 'attached file payload', 'utf8')
    const fileRes = await svc.bridge.sendFiles(betaGrp1ExtId, 'reply_file_1', [
      { path: reportPath, name: 'summary.txt', isImage: false }
    ])
    expect(fileRes).toEqual({ sent: 1 })
    const allGrp1Replies = srv.ops.filter(
      (op) => op.kind === 'reply' && op.targetId === 'om_b_grp1'
    )
    expect(allGrp1Replies.filter((op) => op.msgType === 'file')).toHaveLength(2)
    expect(allGrp1Replies.every((op) => op.replyInThread === false)).toBe(true)

    // 4) New @mention inside an ALREADY-EXISTING human thread stays in-thread even while Bot B default is main_chat.
    await pushGroupMsg(srv, {
      appId: APP_B,
      botOpenId: 'ou_bot_beta',
      botName: 'Beta',
      chatId: 'oc_grp_1',
      senderOpenId: 'ou_owner',
      messageId: 'om_in_human_thread',
      text: '@_user_1 help inside existing thread',
      extra: {
        thread_id: 'omt_human_existing',
        root_id: 'om_human_root',
        parent_id: 'om_human_root',
        create_time: '1700000001000'
      }
    })
    await vi.waitFor(() => expect(deliveries).toHaveLength(4))
    expect(deliveries[3]!.externalId).toBe(larkConversationExternalId(APP_B, 'omt_human_existing'))
    expect(
      srv.ops.find((op) => op.kind === 'reply' && op.targetId === 'om_in_human_thread')
        ?.replyInThread
    ).toBe(true)

    // 5) Switching Bot A from thread -> main_chat keeps Bot A's existing thread follow-up in-thread.
    bots[0] = { ...bots[0]!, larkGroupReplyMode: 'main_chat' }
    const opsBeforeAlphaFollowup = srv.ops.length
    await pushGroupMsg(srv, {
      appId: APP_A,
      botOpenId: 'ou_bot_alpha',
      botName: 'Alpha',
      chatId: 'oc_grp_1',
      senderOpenId: 'ou_owner',
      messageId: 'om_a_followup',
      text: 'continue in original thread',
      mention: false,
      extra: { thread_id: 'omt_om_a_grp1', root_id: 'om_a_grp1', parent_id: 'om_a_grp1' }
    })
    await vi.waitFor(() => expect(deliveries).toHaveLength(5))
    expect(deliveries[4]!.externalId).toBe(alphaExtId)
    outbox.rows.push({
      account: larkReplyAccount(APP_A),
      deliveryId: 'om_a_followup',
      conversation: { source: 'lark', externalId: alphaExtId },
      sessionId: 'sess_alpha_grp1',
      epoch: 'ep_1',
      messageId: 'm_a_2',
      queued: false,
      fill: {
        outcome: 'answered',
        answerDeliveryId: 'om_a_followup',
        prose: 'Still in thread.',
        tookMs: 200,
        filledAt: 1_700_000_002_000
      }
    })
    svc.repliesFilled()
    await vi.waitFor(() => expect(outbox.rows).toHaveLength(0))
    const alphaFollowupReplies = srv.ops
      .slice(opsBeforeAlphaFollowup)
      .filter((op) => op.kind === 'reply' && op.targetId === 'om_a_grp1')
    expect(alphaFollowupReplies.length).toBeGreaterThanOrEqual(1)
    expect(alphaFollowupReplies.every((op) => op.replyInThread === true)).toBe(true)

    // 6) Switching Bot B from main_chat -> thread keeps Bot B's already-started main_chat conversation pinned to main_chat.
    bots[1] = { ...bots[1]!, larkGroupReplyMode: 'thread' }
    const opsBeforeBetaFollowup = srv.ops.length
    await pushGroupMsg(srv, {
      appId: APP_B,
      botOpenId: 'ou_bot_beta',
      botName: 'Beta',
      chatId: 'oc_grp_2',
      senderOpenId: 'ou_owner',
      messageId: 'om_b_grp2_followup',
      text: 'follow up in main chat',
      mention: false,
      extra: { root_id: 'om_b_grp2', parent_id: 'om_b_grp2' }
    })
    await vi.waitFor(() => expect(deliveries).toHaveLength(6))
    expect(deliveries[5]!.externalId).toBe(betaGrp2ExtId)
    outbox.rows.push({
      account: larkReplyAccount(APP_B),
      deliveryId: 'om_b_grp2_followup',
      conversation: { source: 'lark', externalId: betaGrp2ExtId },
      sessionId: 'sess_beta_grp2',
      epoch: 'ep_1',
      messageId: 'm_b_2',
      queued: false,
      fill: {
        outcome: 'answered',
        answerDeliveryId: 'om_b_grp2_followup',
        prose: 'Still in main chat.',
        tookMs: 200,
        filledAt: 1_700_000_003_000
      }
    })
    svc.repliesFilled()
    await vi.waitFor(() => expect(outbox.rows).toHaveLength(0))
    const betaFollowupReplies = srv.ops
      .slice(opsBeforeBetaFollowup)
      .filter((op) => op.kind === 'reply' && op.targetId === 'om_b_grp2')
    expect(betaFollowupReplies.length).toBeGreaterThanOrEqual(1)
    expect(betaFollowupReplies.every((op) => op.replyInThread === false)).toBe(true)

    // 7) If someone later opens a real thread on top of a main_chat root, in-thread messages stay in that thread.
    await pushGroupMsg(srv, {
      appId: APP_B,
      botOpenId: 'ou_bot_beta',
      botName: 'Beta',
      chatId: 'oc_grp_2',
      senderOpenId: 'ou_owner',
      messageId: 'om_b_later_thread_msg',
      text: '@_user_1 moved into a thread',
      extra: {
        thread_id: 'omt_later_on_b2',
        root_id: 'om_b_grp2',
        parent_id: 'om_b_grp2'
      }
    })
    await vi.waitFor(() => expect(deliveries).toHaveLength(7))
    expect(deliveries[6]!.externalId).toBe(larkConversationExternalId(APP_B, 'omt_later_on_b2'))
    expect(
      srv.ops.find((op) => op.kind === 'reply' && op.targetId === 'om_b_later_thread_msg')
        ?.replyInThread
    ).toBe(true)
  })

  it('isolates context, delivery, and Stop across two concurrent users in the same main-chat group (including shared quoted parent)', async () => {
    const bot = makeTestBot({
      id: 'bot-main-concurrent',
      name: 'Sage',
      larkGroupReplyMode: 'main_chat',
      members: [
        {
          id: 'oc_shared_grp',
          name: 'Shared Group',
          kind: 'group',
          source: 'lark',
          workspaceId: APP_A
        },
        { id: 'ou_alice', name: 'Alice', source: 'lark', workspaceId: APP_A },
        { id: 'ou_bob', name: 'Bob', source: 'lark', workspaceId: APP_A }
      ]
    })
    const {
      server: srv,
      service: svc,
      deliveries,
      cancels,
      outbox
    } = await boot({
      bots: [bot],
      apps: [
        {
          appId: APP_A,
          appSecret: 'sec_concurrent',
          botId: bot.id,
          botOpenId: 'ou_bot_sage',
          botName: 'Sage',
          ownerOpenId: 'ou_owner',
          ownerName: 'Owner',
          messagesById: {
            om_shared_alert: [
              {
                message_id: 'om_shared_alert',
                chat_id: 'oc_shared_grp',
                msg_type: 'text',
                sender: { id: 'ou_owner', sender_type: 'user' },
                body: { content: JSON.stringify({ text: 'Build #42 failed' }) }
              }
            ]
          }
        }
      ]
    })

    // Alice and Bob concurrently @mention Sage in the same group, both quoting the same alert message.
    await Promise.all([
      pushGroupMsg(srv, {
        appId: APP_A,
        botOpenId: 'ou_bot_sage',
        botName: 'Sage',
        chatId: 'oc_shared_grp',
        senderOpenId: 'ou_alice',
        messageId: 'om_alice_req',
        text: '@_user_1 inspect macOS logs',
        extra: { parent_id: 'om_shared_alert', root_id: 'om_shared_alert' }
      }),
      pushGroupMsg(srv, {
        appId: APP_A,
        botOpenId: 'ou_bot_sage',
        botName: 'Sage',
        chatId: 'oc_shared_grp',
        senderOpenId: 'ou_bob',
        messageId: 'om_bob_req',
        text: '@_user_1 inspect Windows logs',
        extra: { parent_id: 'om_shared_alert', root_id: 'om_shared_alert' }
      })
    ])
    await vi.waitFor(() => expect(deliveries).toHaveLength(2))

    const aliceExtId = larkConversationExternalId(APP_A, 'om_alice_req')
    const bobExtId = larkConversationExternalId(APP_A, 'om_bob_req')
    const aliceDelivery = deliveries.find((d) => d.deliveryId === 'om_alice_req')!
    const bobDelivery = deliveries.find((d) => d.deliveryId === 'om_bob_req')!
    expect(aliceDelivery.externalId).toBe(aliceExtId)
    expect(bobDelivery.externalId).toBe(bobExtId)
    expect(aliceDelivery.text).toBe('inspect macOS logs')
    expect(bobDelivery.text).toBe('inspect Windows logs')
    expect(aliceDelivery.asker?.userId).toBe('ou_alice')
    expect(bobDelivery.asker?.userId).toBe('ou_bob')
    expect(aliceDelivery.asker?.context).toEqual([
      { kind: 'quoted', name: 'Owner', text: 'Build #42 failed' }
    ])
    expect(bobDelivery.asker?.context).toEqual([
      { kind: 'quoted', name: 'Owner', text: 'Build #42 failed' }
    ])

    const aliceStatusOp = srv.ops.find(
      (op) => op.kind === 'reply' && op.targetId === 'om_alice_req'
    )!
    const bobStatusOp = srv.ops.find((op) => op.kind === 'reply' && op.targetId === 'om_bob_req')!
    expect(aliceStatusOp.replyInThread).toBe(false)
    expect(bobStatusOp.replyInThread).toBe(false)
    expect(aliceStatusOp.content).toContain(aliceExtId)
    expect(bobStatusOp.content).toContain(bobExtId)

    // Clicking Stop on Alice's status card cancels ONLY Alice's conversation.
    const stopAck = await srv.pushEvent(APP_A, 'card.action.trigger', {
      operator: { open_id: 'ou_alice' },
      action: { tag: 'button', value: { action: 'stop', externalId: aliceExtId } },
      context: { open_message_id: aliceStatusOp.messageId, open_chat_id: 'oc_shared_grp' }
    })
    expect(stopAck.ackData).toEqual({ toast: { type: 'info', content: 'Stopping…' } })
    expect(cancels).toEqual([{ externalId: aliceExtId, turnId: undefined }])

    // Alice's turn settles as stopped (folds her card), while Bob's turn delivers his answer + file to om_bob_req.
    outbox.rows.push(
      {
        account: larkReplyAccount(APP_A),
        deliveryId: 'om_alice_req',
        conversation: { source: 'lark', externalId: aliceExtId },
        sessionId: 'sess_alice',
        epoch: 'ep_1',
        messageId: 'm_alice',
        queued: false,
        fill: {
          outcome: 'cancelled',
          answerDeliveryId: 'om_alice_req',
          tookMs: 300,
          filledAt: 1_700_000_005_000
        }
      },
      {
        account: larkReplyAccount(APP_A),
        deliveryId: 'om_bob_req',
        conversation: { source: 'lark', externalId: bobExtId },
        sessionId: 'sess_bob',
        epoch: 'ep_1',
        messageId: 'm_bob',
        queued: false,
        fill: {
          outcome: 'answered',
          answerDeliveryId: 'om_bob_req',
          prose: 'Windows build passed after retry.',
          tookMs: 900,
          filledAt: 1_700_000_006_000
        }
      }
    )
    svc.repliesFilled()
    await vi.waitFor(() => expect(outbox.rows).toHaveLength(0))

    expect(
      srv.ops.some(
        (op) =>
          op.kind === 'patch' &&
          op.messageId === aliceStatusOp.messageId &&
          op.content?.includes('Stopped')
      )
    ).toBe(true)
    expect(
      srv.ops.some(
        (op) =>
          op.kind === 'reply' &&
          op.targetId === 'om_bob_req' &&
          op.replyInThread === false &&
          op.content?.includes('Windows build passed after retry.')
      )
    ).toBe(true)
    expect(
      srv.ops.some(
        (op) =>
          op.kind === 'reply' &&
          op.targetId === 'om_alice_req' &&
          op.content?.includes('Windows build passed')
      )
    ).toBe(false)
  })

  it('supports a per-group reply mode override resolver while falling back to the bot default', async () => {
    const bot = makeTestBot({
      id: 'bot-ext',
      name: 'ExtBot',
      larkGroupReplyMode: 'thread',
      members: [
        {
          id: 'oc_grp_default',
          name: 'Default Group',
          kind: 'group',
          source: 'lark',
          workspaceId: APP_A
        },
        {
          id: 'oc_grp_override',
          name: 'Override Group',
          kind: 'group',
          source: 'lark',
          workspaceId: APP_A
        }
      ]
    })
    const { server: srv, deliveries } = await boot({
      bots: [bot],
      apps: [
        {
          appId: APP_A,
          appSecret: 'sec_ext',
          botId: bot.id,
          botOpenId: 'ou_bot_ext',
          botName: 'ExtBot',
          ownerOpenId: 'ou_owner'
        }
      ],
      resolveGroupReplyMode: (ctx) =>
        ctx.chatId === 'oc_grp_override' ? 'main_chat' : resolveLarkGroupReplyMode(ctx)
    })

    await pushGroupMsg(srv, {
      appId: APP_A,
      botOpenId: 'ou_bot_ext',
      botName: 'ExtBot',
      chatId: 'oc_grp_default',
      senderOpenId: 'ou_owner',
      messageId: 'om_ext_default',
      text: '@_user_1 use bot default'
    })
    await pushGroupMsg(srv, {
      appId: APP_A,
      botOpenId: 'ou_bot_ext',
      botName: 'ExtBot',
      chatId: 'oc_grp_override',
      senderOpenId: 'ou_owner',
      messageId: 'om_ext_override',
      text: '@_user_1 use group override'
    })
    await vi.waitFor(() => expect(deliveries).toHaveLength(2))

    expect(
      srv.ops.find((op) => op.kind === 'reply' && op.targetId === 'om_ext_default')?.replyInThread
    ).toBe(true)
    expect(
      srv.ops.find((op) => op.kind === 'reply' && op.targetId === 'om_ext_override')?.replyInThread
    ).toBe(false)
  })

  it('continues separate main-chat conversations by parentId when mentions quote the same earlier post', async () => {
    const bot = makeTestBot({
      id: 'bot-quote',
      name: 'QuoteBot',
      larkGroupReplyMode: 'main_chat',
      members: [
        { id: 'oc_grp_q', name: 'Quote Group', kind: 'group', source: 'lark', workspaceId: APP_A }
      ]
    })
    const {
      server: srv,
      service: svc,
      deliveries,
      outbox
    } = await boot({
      bots: [bot],
      apps: [
        {
          appId: APP_A,
          appSecret: 'sec_q',
          botId: bot.id,
          botOpenId: 'ou_bot_q',
          botName: 'QuoteBot',
          ownerOpenId: 'ou_owner',
          messagesById: {
            om_earlier: [
              {
                message_id: 'om_earlier',
                chat_id: 'oc_grp_q',
                msg_type: 'text',
                sender: { id: 'ou_owner', sender_type: 'user' },
                body: { content: JSON.stringify({ text: 'Earlier group post' }) }
              }
            ]
          }
        }
      ]
    })

    const send = (
      messageId: string,
      text: string,
      extra: Record<string, unknown>,
      mention = true
    ) =>
      pushGroupMsg(srv, {
        appId: APP_A,
        botOpenId: 'ou_bot_q',
        botName: 'QuoteBot',
        chatId: 'oc_grp_q',
        senderOpenId: 'ou_owner',
        messageId,
        text,
        mention,
        extra
      })

    await send('om_q1', '@_user_1 first question', {
      root_id: 'om_earlier',
      parent_id: 'om_earlier'
    })
    await vi.waitFor(() => expect(deliveries).toHaveLength(1))
    await send('om_q2', '@_user_1 second question', {
      root_id: 'om_earlier',
      parent_id: 'om_earlier'
    })
    await vi.waitFor(() => expect(deliveries).toHaveLength(2))

    const card1 = srv.ops.find((op) => op.kind === 'reply' && op.targetId === 'om_q1')?.messageId
    const card2 = srv.ops.find((op) => op.kind === 'reply' && op.targetId === 'om_q2')?.messageId
    expect(card1).toBeTruthy()
    expect(card2).toBeTruthy()
    expect(svc.stateStore.findThread(APP_A, { replyMessageId: card1! })?.threadId).toBe('om_q1')
    expect(svc.stateStore.findThread(APP_A, { replyMessageId: card2! })?.threadId).toBe('om_q2')

    // Settle om_q1's initial turn so the next follow-up must open a fresh status card,
    // then send two overlapping parentId-matched follow-ups: they must serialize on om_q1
    // so the second joins the first status card instead of replacing and deleting it.
    outbox.rows.push({
      account: larkReplyAccount(APP_A),
      deliveryId: 'om_q1',
      conversation: { source: 'lark', externalId: larkConversationExternalId(APP_A, 'om_q1') },
      sessionId: 'sess_q1',
      epoch: 'ep_1',
      messageId: 'm_q1',
      queued: false,
      fill: {
        outcome: 'answered',
        answerDeliveryId: 'om_q1',
        prose: 'First answer.',
        tookMs: 100,
        filledAt: 1_700_000_009_000
      }
    })
    svc.repliesFilled()
    await vi.waitFor(() => expect(outbox.rows).toHaveLength(0))

    // Replying to each bot card with inherited root_id='om_earlier' and no @mention routes back to its own conversation.
    await send(
      'om_q2_follow',
      'follow up on second',
      { root_id: 'om_earlier', parent_id: card2 },
      false
    )
    await vi.waitFor(() => expect(deliveries).toHaveLength(3))
    expect(deliveries[2]).toMatchObject({
      kind: 'send',
      externalId: larkConversationExternalId(APP_A, 'om_q2')
    })

    const opsBeforeConcurrent = srv.ops.length
    await Promise.all([
      send('om_q1_conc_1', '@_user_1 concurrent 1', { root_id: 'om_earlier', parent_id: card1 }),
      send('om_q1_conc_2', '@_user_1 concurrent 2', { root_id: 'om_earlier', parent_id: card1 })
    ])
    await vi.waitFor(() => expect(deliveries).toHaveLength(5))
    expect(deliveries[3]).toMatchObject({
      kind: 'send',
      externalId: larkConversationExternalId(APP_A, 'om_q1')
    })
    expect(deliveries[4]).toMatchObject({
      kind: 'send',
      externalId: larkConversationExternalId(APP_A, 'om_q1')
    })
    const concurrentOps = srv.ops.slice(opsBeforeConcurrent)
    expect(concurrentOps.filter((op) => op.kind === 'reply')).toHaveLength(1)
    expect(concurrentOps.filter((op) => op.kind === 'delete')).toHaveLength(0)
  })
})
