// Durability, fault-injection, and ultra-early follow-up serialization tests for main_chat Lark group replies.
import { mkdirSync, mkdtempSync, rmdirSync, rmSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BotSchema, botLarkGroupReplyMode } from '../../shared/bot-types'
import { BotUpdate } from '../../shared/rpc-contract/bots-params'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { makeTestBot } from './__tests__/lark-test-bot'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { FakeLarkServer } from './__tests__/fake-lark-server'
import { makeFakeJournal } from './__tests__/fake-reply-journal'
import {
  flushMainChatDelivery,
  getMainChatDeliveryProgress,
  resumeMainChatDeliveryFlush
} from './lark-answer-delivery'
import { LarkHostService } from './lark-host-service'
import { larkConversationExternalId, larkReplyAccount } from './lark-message-text'
import { LarkApiError, LarkRestClient } from './lark-rest-client'
import { LarkStateStore } from './lark-state-store'

const APP_ID = 'cli_a1b2c3d4e5f60901'
const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')
const LONG_MARKDOWN = `${'Detailed analysis line.\n'.repeat(1_200)}End.`

describe('Lark main_chat reply binding durability and opening serialization', () => {
  let dir = ''
  let server: FakeLarkServer | null = null
  let service: LarkHostService | null = null
  let previousSecretStore: PropertyDescriptor | undefined

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'lark-main-chat-durability-'))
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

  async function setupMainChatHarness() {
    const bot = makeTestBot({
      id: 'bot-durable',
      name: 'DurableBot',
      larkGroupReplyMode: 'main_chat',
      members: [
        {
          id: 'oc_grp_dur',
          name: 'Durable Group',
          kind: 'group',
          source: 'lark',
          workspaceId: APP_ID
        }
      ]
    })
    server = new FakeLarkServer()
    server.registerApp({
      appId: APP_ID,
      appSecret: 'sec_dur',
      botOpenId: 'ou_bot_dur',
      botName: 'DurableBot',
      messagesById: {
        om_earlier: [
          {
            message_id: 'om_earlier',
            chat_id: 'oc_grp_dur',
            msg_type: 'text',
            sender: { id: 'ou_owner', sender_type: 'user' },
            body: { content: JSON.stringify({ text: 'Earlier post' }) }
          }
        ]
      }
    })
    await server.start()

    const linked = new Set<string>()
    const deliveries: { kind: 'start' | 'send'; externalId: string; deliveryId: string }[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test seam for start/send capture.
    const seam = {
      watch: () => () => {},
      receipts: { known: () => false },
      linkedChat: (key: { externalId: string }) =>
        linked.has(key.externalId) ? { sessionId: `sess_${key.externalId}` } : null,
      start: async (_host: unknown, key: { externalId: string }, deliveryId: string) => {
        linked.add(key.externalId)
        deliveries.push({ kind: 'start', externalId: key.externalId, deliveryId })
        return { conversation: key, initial: { outcome: 'accepted' as const } }
      },
      send: async (_host: unknown, key: { externalId: string }, deliveryId: string) => {
        deliveries.push({ kind: 'send', externalId: key.externalId, deliveryId })
        return { outcome: 'accepted' as const }
      }
    } as unknown as ExternalConversationSeam

    const outbox = makeFakeJournal()
    service = new LarkHostService({
      userDataPath: dir,
      domainOverride: server.baseUrl,
      seam: () => seam,
      host: () => ({}),
      replyJournal: () => outbox.journal,
      getBots: () => [bot],
      isEnabled: () => true,
      outboxRetryBaseMs: 25
    })
    await service.credentialStore.saveApp({
      botId: bot.id,
      appId: APP_ID,
      appSecret: 'sec_dur',
      region: 'feishu',
      botOpenId: 'ou_bot_dur',
      botName: 'DurableBot',
      ownerOpenId: 'ou_owner'
    })
    await service.start()
    await server.waitForClient(APP_ID)

    const push = (
      messageId: string,
      text: string,
      extra: Record<string, unknown> = {},
      mention = true
    ) =>
      server!.pushEvent(APP_ID, 'im.message.receive_v1', {
        sender: { sender_id: { open_id: 'ou_owner' }, sender_type: 'user' },
        message: {
          message_id: messageId,
          chat_id: 'oc_grp_dur',
          chat_type: 'group',
          message_type: 'text',
          content: JSON.stringify({ text }),
          ...(mention
            ? {
                mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot_dur' }, name: 'DurableBot' }]
              }
            : {}),
          ...extra
        }
      })

    const enqueueAnswer = (openId: string, prose: string) => {
      const extId = larkConversationExternalId(APP_ID, openId)
      outbox.rows.push({
        account: larkReplyAccount(APP_ID),
        deliveryId: openId,
        conversation: { source: 'lark', externalId: extId },
        sessionId: 'sess_dur',
        epoch: 'ep_1',
        messageId: `m_${openId}`,
        queued: false,
        fill: {
          outcome: 'answered',
          answerDeliveryId: openId,
          prose,
          tookMs: 120,
          filledAt: 1_700_000_002_000
        }
      })
      service!.repliesFilled()
      return extId
    }

    const readPersistedThreadId = async (replyMessageId: string) => {
      const recovered = new LarkStateStore(service!.stateStore.path)
      try {
        await recovered.load()
        return recovered.findThread(APP_ID, { replyMessageId })?.threadId
      } finally {
        recovered.close()
      }
    }

    return {
      server: server!,
      service: service!,
      outbox,
      deliveries,
      push,
      enqueueAnswer,
      readPersistedThreadId
    }
  }

  it('flushes main_chat answer replyMessageIds to disk before outbox completion and serializes an ultra-early follow-up to the opening mention', async () => {
    const { server, outbox, deliveries, push, enqueueAnswer, readPersistedThreadId } =
      await setupMainChatHarness()

    await Promise.all([
      push('om_open_1', '@_user_1 start task', { root_id: 'om_earlier', parent_id: 'om_earlier' }),
      push(
        'om_early_follow',
        'extra detail',
        { root_id: 'om_earlier', parent_id: 'om_open_1' },
        false
      )
    ])
    await vi.waitFor(() => expect(deliveries).toHaveLength(2))
    const extId = larkConversationExternalId(APP_ID, 'om_open_1')
    expect(deliveries).toEqual([
      { kind: 'start', externalId: extId, deliveryId: 'om_open_1' },
      { kind: 'send', externalId: extId, deliveryId: 'om_early_follow' }
    ])

    enqueueAnswer('om_open_1', 'Durable main-chat answer.')
    await vi.waitFor(() => expect(outbox.rows).toHaveLength(0))

    const answerOps = server.ops.filter((op) => op.kind === 'reply' && op.targetId === 'om_open_1')
    const answerCardId = answerOps.at(-1)?.messageId
    expect(answerCardId).toBeTruthy()
    expect(await readPersistedThreadId(answerCardId!)).toBe('om_open_1')
  })

  it('keeps the outbox row unacked when stateStore flush fails after posting and retries only the flush without duplicating the answer', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const { service, outbox, deliveries, push, enqueueAnswer, readPersistedThreadId } =
      await setupMainChatHarness()

    await push('om_open_disk_fail', '@_user_1 start disk test')
    await vi.waitFor(() => expect(deliveries).toHaveLength(1))
    await service.stateStore.flush()

    const replySpy = vi.spyOn(LarkRestClient.prototype, 'replyMessage')
    const statePath = service.stateStore.path
    const realFlush = service.stateStore.flush.bind(service.stateStore)
    let strictFlushCalls = 0
    vi.spyOn(service.stateStore, 'flush').mockImplementation(async (options) => {
      if (options?.throwOnError) {
        strictFlushCalls += 1
        // Let status-card fold pre/post flushes (calls 1-2) succeed, then break disk on the binding flush (call 3).
        if (strictFlushCalls === 3) {
          rmSync(statePath, { force: true })
          mkdirSync(statePath)
        }
      }
      return realFlush(options)
    })

    enqueueAnswer('om_open_disk_fail', 'Answer posted before transient disk failure.')
    await vi.waitFor(() => expect(strictFlushCalls).toBeGreaterThanOrEqual(4))

    // Count actual replyMessage calls (FakeLarkServer deduplicates by uuid without adding ops).
    const countAnswerReplyCalls = () =>
      replySpy.mock.calls.filter(
        ([input]) => input.messageId === 'om_open_disk_fail' && input.uuid === 'om_open_disk_fail'
      )
    expect(outbox.rows).toHaveLength(1)
    expect(countAnswerReplyCalls()).toHaveLength(1)

    rmdirSync(statePath)
    await vi.waitFor(() => expect(outbox.rows).toHaveLength(0))

    expect(countAnswerReplyCalls()).toHaveLength(1)
    const answerResult = await replySpy.mock.results.find(
      (_, idx) =>
        replySpy.mock.calls[idx]?.[0].messageId === 'om_open_disk_fail' &&
        replySpy.mock.calls[idx]?.[0].uuid === 'om_open_disk_fail'
    )?.value
    expect(answerResult?.messageId).toBeTruthy()
    expect(await readPersistedThreadId(answerResult.messageId)).toBe('om_open_disk_fail')
  })

  it('persists a published main_chat preview binding before terminal acknowledgement when the attachment post is permanently refused', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const { server, service, outbox, deliveries, push, enqueueAnswer, readPersistedThreadId } =
      await setupMainChatHarness()

    await push('om_open_perm_file', '@_user_1 generate long report')
    await vi.waitFor(() => expect(deliveries).toHaveLength(1))
    await service.stateStore.flush()

    let fileAttempts = 0
    const realReply = LarkRestClient.prototype.replyMessage
    vi.spyOn(LarkRestClient.prototype, 'replyMessage').mockImplementation(async function (
      this: LarkRestClient,
      input
    ) {
      if (input.msgType === 'file') {
        fileAttempts += 1
        throw new LarkApiError({
          path: `/open-apis/im/v1/messages/${input.messageId}/reply`,
          httpStatus: 400,
          code: 230001,
          apiMessage: 'invalid file message'
        })
      }
      return realReply.call(this, input)
    })

    enqueueAnswer('om_open_perm_file', LONG_MARKDOWN)
    await vi.waitFor(() => expect(outbox.rows).toHaveLength(0))

    expect(fileAttempts).toBe(1)
    expect(server.uploads).toHaveLength(1)
    const previewReplies = server.ops.filter(
      (op) =>
        op.kind === 'reply' &&
        op.targetId === 'om_open_perm_file' &&
        op.uuid === 'om_open_perm_file:card'
    )
    expect(previewReplies).toHaveLength(1)
    const previewId = previewReplies[0]!.messageId
    expect(await readPersistedThreadId(previewId)).toBe('om_open_perm_file')
  })

  it('retries only the failed attachment without re-uploading or duplicating the preview card on transient file failure, and persists both bindings', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const { server, service, outbox, deliveries, push, enqueueAnswer, readPersistedThreadId } =
      await setupMainChatHarness()

    await push('om_open_trans_file', '@_user_1 generate retryable long report')
    await vi.waitFor(() => expect(deliveries).toHaveLength(1))
    await service.stateStore.flush()

    let fileAttempts = 0
    const realReply = LarkRestClient.prototype.replyMessage
    vi.spyOn(LarkRestClient.prototype, 'replyMessage').mockImplementation(async function (
      this: LarkRestClient,
      input
    ) {
      if (input.msgType === 'file') {
        fileAttempts += 1
        if (fileAttempts === 1) {
          throw new LarkApiError({
            path: `/open-apis/im/v1/messages/${input.messageId}/reply`,
            httpStatus: 500,
            code: null,
            apiMessage: 'temporary gateway error'
          })
        }
      }
      return realReply.call(this, input)
    })

    enqueueAnswer('om_open_trans_file', LONG_MARKDOWN)
    await vi.waitFor(() => expect(outbox.rows).toHaveLength(0))

    expect(fileAttempts).toBe(2)
    expect(server.uploads).toHaveLength(1)
    const previewReplies = server.ops.filter(
      (op) =>
        op.kind === 'reply' &&
        op.targetId === 'om_open_trans_file' &&
        op.uuid === 'om_open_trans_file:card'
    )
    const fileReplies = server.ops.filter(
      (op) =>
        op.kind === 'reply' &&
        op.targetId === 'om_open_trans_file' &&
        op.uuid === 'om_open_trans_file:file'
    )
    expect(previewReplies).toHaveLength(1)
    expect(fileReplies).toHaveLength(1)
    expect(await readPersistedThreadId(previewReplies[0]!.messageId)).toBe('om_open_trans_file')
    expect(await readPersistedThreadId(fileReplies[0]!.messageId)).toBe('om_open_trans_file')
  })

  it('defers terminal acknowledgement when permanent attachment refusal coincides with a disk write failure and retries only the flush', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const { server, service, outbox, deliveries, push, enqueueAnswer, readPersistedThreadId } =
      await setupMainChatHarness()

    await push('om_open_perm_disk', '@_user_1 generate double-fault long report')
    await vi.waitFor(() => expect(deliveries).toHaveLength(1))
    await service.stateStore.flush()

    const statePath = service.stateStore.path
    const realFlush = service.stateStore.flush.bind(service.stateStore)
    let strictFlushCalls = 0
    vi.spyOn(service.stateStore, 'flush').mockImplementation(async (options) => {
      if (options?.throwOnError) {
        strictFlushCalls += 1
      }
      const res = await realFlush(options)
      // Break disk right after onPreviewSent checkpoint flush finishes (call 3) so permanent :file refusal hits disk failure on terminal flush.
      if (options?.throwOnError && strictFlushCalls === 3) {
        rmSync(statePath, { force: true })
        mkdirSync(statePath)
      }
      return res
    })

    let fileAttempts = 0
    const realReply = LarkRestClient.prototype.replyMessage
    vi.spyOn(LarkRestClient.prototype, 'replyMessage').mockImplementation(async function (
      this: LarkRestClient,
      input
    ) {
      if (input.msgType === 'file') {
        fileAttempts += 1
        throw new LarkApiError({
          path: `/open-apis/im/v1/messages/${input.messageId}/reply`,
          httpStatus: 400,
          code: 230001,
          apiMessage: 'invalid file message'
        })
      }
      return realReply.call(this, input)
    })

    enqueueAnswer('om_open_perm_disk', LONG_MARKDOWN)
    await vi.waitFor(() => expect(strictFlushCalls).toBeGreaterThanOrEqual(5))

    // Outbox stays pending while disk fails; neither preview nor file is retried.
    expect(outbox.rows).toHaveLength(1)
    expect(fileAttempts).toBe(1)
    expect(server.uploads).toHaveLength(1)

    rmdirSync(statePath)
    await vi.waitFor(() => expect(outbox.rows).toHaveLength(0))

    expect(fileAttempts).toBe(1)
    expect(server.uploads).toHaveLength(1)
    const previewReplies = server.ops.filter(
      (op) =>
        op.kind === 'reply' &&
        op.targetId === 'om_open_perm_disk' &&
        op.uuid === 'om_open_perm_disk:card'
    )
    expect(previewReplies).toHaveLength(1)
    expect(await readPersistedThreadId(previewReplies[0]!.messageId)).toBe('om_open_perm_disk')
  })

  it('retains awaitingFlush progress entries beyond 500 failed flushes so retries do not re-send earlier answers', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const statePath = join(dir, 'eviction-state.json')
    const store = new LarkStateStore(statePath)
    try {
      await store.load()
      store.upsertThread({
        appId: APP_ID,
        threadId: 'om_root',
        rootMessageId: 'om_root',
        chatId: 'oc_grp_dur',
        botId: 'bot-durable',
        replyMode: 'main_chat'
      })
      mkdirSync(statePath)
      for (let i = 0; i < 505; i += 1) {
        await expect(flushMainChatDelivery(store, `${APP_ID}\0delivery_${i}`)).rejects.toThrow()
      }
      expect(getMainChatDeliveryProgress(store, `${APP_ID}\0delivery_0`)?.awaitingFlush).toBe(true)
      expect(getMainChatDeliveryProgress(store, `${APP_ID}\0delivery_504`)?.awaitingFlush).toBe(
        true
      )

      rmdirSync(statePath)
      expect(await resumeMainChatDeliveryFlush(store, `${APP_ID}\0delivery_0`)).toBe(true)
      expect(getMainChatDeliveryProgress(store, `${APP_ID}\0delivery_0`)).toBeUndefined()
    } finally {
      store.close()
    }
  })

  it('persists the preview binding before attachment delivery so a crash before attachment followed by permanent upload refusal on restart still routes follow-ups', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const {
      server,
      service: firstService,
      outbox,
      deliveries,
      push,
      enqueueAnswer
    } = await setupMainChatHarness()

    await push('om_open_crash_perm', '@_user_1 start crash-restart report')
    await vi.waitFor(() => expect(deliveries).toHaveLength(1))
    await firstService.stateStore.flush()

    const filePostStarted = Promise.withResolvers<void>()
    const realReply = LarkRestClient.prototype.replyMessage
    const replySpy = vi
      .spyOn(LarkRestClient.prototype, 'replyMessage')
      .mockImplementation(async function (this: LarkRestClient, input) {
        if (input.msgType === 'file') {
          filePostStarted.resolve()
          throw new Error('simulated abrupt host disconnect during file post')
        }
        return realReply.call(this, input)
      })

    const extId = enqueueAnswer('om_open_crash_perm', LONG_MARKDOWN)
    await filePostStarted.promise
    await vi.waitFor(() =>
      expect(
        server.ops.some((op) => op.kind === 'reply' && op.uuid === 'om_open_crash_perm:card')
      ).toBe(true)
    )
    const previewId = server.ops.find(
      (op) => op.kind === 'reply' && op.uuid === 'om_open_crash_perm:card'
    )!.messageId

    // Simulate abrupt stop without any extra manual flush; outbox row remains unacked.
    firstService.stop()
    service = null
    replySpy.mockRestore()
    expect(outbox.rows).toHaveLength(1)

    // Restart with fresh in-memory state: persisted checkpoint skips re-upload/card; file post fails permanently (230001).
    const uploadSpy = vi.spyOn(LarkRestClient.prototype, 'uploadFile')
    const restartedReplySpy = vi
      .spyOn(LarkRestClient.prototype, 'replyMessage')
      .mockImplementation(async function (this: LarkRestClient, input) {
        if (input.msgType === 'file') {
          throw new LarkApiError({
            path: `/open-apis/im/v1/messages/${input.messageId}/reply`,
            httpStatus: 400,
            code: 230001,
            apiMessage: 'invalid file message'
          })
        }
        return realReply.call(this, input)
      })
    const bot = makeTestBot({
      id: 'bot-durable',
      name: 'DurableBot',
      larkGroupReplyMode: 'main_chat',
      members: [
        {
          id: 'oc_grp_dur',
          name: 'Durable Group',
          kind: 'group',
          source: 'lark',
          workspaceId: APP_ID
        }
      ]
    })
    const restartedDeliveries: {
      kind: 'start' | 'send'
      externalId: string
      deliveryId: string
    }[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test seam for restarted follow-up capture.
    const restartedSeam = {
      watch: () => () => {},
      receipts: { known: () => false },
      linkedChat: (key: { externalId: string }) =>
        key.externalId === extId ? { sessionId: `sess_${extId}` } : null,
      start: async (_host: unknown, key: { externalId: string }, deliveryId: string) => {
        restartedDeliveries.push({ kind: 'start', externalId: key.externalId, deliveryId })
        return { conversation: key, initial: { outcome: 'accepted' as const } }
      },
      send: async (_host: unknown, key: { externalId: string }, deliveryId: string) => {
        restartedDeliveries.push({ kind: 'send', externalId: key.externalId, deliveryId })
        return { outcome: 'accepted' as const }
      }
    } as unknown as ExternalConversationSeam

    service = new LarkHostService({
      userDataPath: dir,
      domainOverride: server.baseUrl,
      seam: () => restartedSeam,
      host: () => ({}),
      replyJournal: () => outbox.journal,
      getBots: () => [bot],
      isEnabled: () => true,
      outboxRetryBaseMs: 25
    })
    await service.start()
    await server.waitForClient(APP_ID)
    service.repliesFilled()

    // Restarted file post permanently refused -> outbox marks done without re-uploading or re-sending card; preview survives.
    await vi.waitFor(() => expect(outbox.rows).toHaveLength(0))
    expect(uploadSpy).not.toHaveBeenCalled()
    expect(
      restartedReplySpy.mock.calls.filter(([input]) => input.uuid === 'om_open_crash_perm:card')
    ).toHaveLength(0)
    expect(service.stateStore.findThread(APP_ID, { replyMessageId: previewId })?.threadId).toBe(
      'om_open_crash_perm'
    )

    // Unmentioned follow-up replying to the visible preview card still continues the saved conversation.
    await push(
      'om_follow_after_crash',
      'continue from preview',
      { parent_id: previewId, root_id: 'om_open_crash_perm' },
      false
    )
    await vi.waitFor(() => expect(restartedDeliveries).toHaveLength(1))
    expect(restartedDeliveries).toEqual([
      { kind: 'send', externalId: extId, deliveryId: 'om_follow_after_crash' }
    ])
  })

  it('defaults larkGroupReplyMode to thread for legacy/malformed bots and round-trips valid BotUpdate modes', () => {
    const base = {
      id: 'bot-scout',
      name: 'Scout',
      hostId: 'local' as const,
      folder: 'scout',
      folderWorkspaceId: 'folder:scout',
      agent: 'claude' as const,
      avatar: null,
      paused: false,
      notifications: { needsPermission: true, taskComplete: false, couldNotFinish: true },
      members: [],
      slack: null,
      linear: null,
      github: null,
      createdAt: 1,
      updatedAt: 1
    }
    const legacy = BotSchema.parse(base)
    expect(legacy.larkGroupReplyMode).toBeUndefined()
    expect(botLarkGroupReplyMode(legacy)).toBe('thread')

    const mainChat = BotSchema.parse({ ...base, larkGroupReplyMode: 'main_chat' })
    expect(mainChat.larkGroupReplyMode).toBe('main_chat')
    expect(botLarkGroupReplyMode(mainChat)).toBe('main_chat')

    const malformed = BotSchema.parse({ ...base, larkGroupReplyMode: 'invalid_mode' })
    expect(malformed.larkGroupReplyMode).toBeUndefined()
    expect(botLarkGroupReplyMode(malformed)).toBe('thread')

    expect(
      BotUpdate.safeParse({ botId: 'bot-scout', updates: { larkGroupReplyMode: 'main_chat' } })
        .success
    ).toBe(true)
    expect(
      BotUpdate.safeParse({ botId: 'bot-scout', updates: { larkGroupReplyMode: 'thread' } }).success
    ).toBe(true)
    expect(
      BotUpdate.safeParse({ botId: 'bot-scout', updates: { larkGroupReplyMode: 'invalid' } })
        .success
    ).toBe(false)
  })

  it('sends reply_in_thread only when replyInThread is true and omits it when false', async () => {
    const httpServer = createServer((req: IncomingMessage, res: ServerResponse) => {
      const chunks: Buffer[] = []
      req.on('data', (chunk: Buffer) => chunks.push(chunk))
      req.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf-8')
        const replyJson = (status: number, payload: unknown) => {
          res.writeHead(status, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify(payload))
        }
        if (req.url === '/open-apis/auth/v3/tenant_access_token/internal') {
          replyJson(200, { code: 0, tenant_access_token: 'tok_ops', expire: 7200 })
          return
        }
        if (req.url === '/open-apis/im/v1/messages/om_root/reply' && req.method === 'POST') {
          expect(JSON.parse(body)).toMatchObject({ reply_in_thread: true })
          replyJson(200, {
            code: 0,
            data: { message_id: 'om_reply_1', thread_id: 'omt_thread_1', root_id: 'om_root' }
          })
          return
        }
        if (req.url === '/open-apis/im/v1/messages/om_main/reply' && req.method === 'POST') {
          expect(JSON.parse(body)).not.toHaveProperty('reply_in_thread')
          replyJson(200, {
            code: 0,
            data: { message_id: 'om_reply_main', root_id: 'om_main' }
          })
          return
        }
        replyJson(404, { code: 404, msg: 'not found' })
      })
    })
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve))
    try {
      const address = httpServer.address()
      if (!address || typeof address === 'string') {
        throw new Error('Expected TCP address')
      }
      const client = new LarkRestClient({
        appId: 'cli_testapp00000001',
        appSecret: 'sec_test_1',
        region: 'lark',
        baseUrl: `http://127.0.0.1:${address.port}`
      })
      expect(
        await client.replyMessage({
          messageId: 'om_root',
          msgType: 'interactive',
          content: { schema: '2.0' },
          replyInThread: true
        })
      ).toEqual({
        messageId: 'om_reply_1',
        threadId: 'omt_thread_1',
        rootId: 'om_root',
        chatId: undefined
      })
      expect(
        await client.replyMessage({
          messageId: 'om_main',
          msgType: 'interactive',
          content: { schema: '2.0' },
          replyInThread: false
        })
      ).toEqual({
        messageId: 'om_reply_main',
        threadId: undefined,
        rootId: 'om_main',
        chatId: undefined
      })
    } finally {
      await new Promise<void>((resolve, reject) =>
        httpServer.close((e) => (e ? reject(e) : resolve()))
      )
    }
  })
})
