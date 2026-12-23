// Durability, fault-injection, and ultra-early follow-up serialization tests for main_chat Lark group replies.
import { mkdirSync, mkdtempSync, rmdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { makeTestBot } from '../bots/bot.test-fixture'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { FakeLarkServer } from './__tests__/fake-lark-server'
import { makeFakeJournal } from './__tests__/fake-reply-journal'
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
    const { server, service, outbox, deliveries, push, enqueueAnswer, readPersistedThreadId } =
      await setupMainChatHarness()

    await push('om_open_disk_fail', '@_user_1 start disk test')
    await vi.waitFor(() => expect(deliveries).toHaveLength(1))
    await service.stateStore.flush()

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

    // While disk writes fail, the row stays pending and retries must not post a second answer card.
    expect(outbox.rows).toHaveLength(1)
    const answerRepliesBeforeRecovery = server.ops.filter(
      (op) =>
        op.kind === 'reply' &&
        op.targetId === 'om_open_disk_fail' &&
        op.uuid === 'om_open_disk_fail'
    )
    expect(answerRepliesBeforeRecovery).toHaveLength(1)

    rmdirSync(statePath)
    await vi.waitFor(() => expect(outbox.rows).toHaveLength(0))

    const answerRepliesAfterRecovery = server.ops.filter(
      (op) =>
        op.kind === 'reply' &&
        op.targetId === 'om_open_disk_fail' &&
        op.uuid === 'om_open_disk_fail'
    )
    expect(answerRepliesAfterRecovery).toHaveLength(1)
    expect(await readPersistedThreadId(answerRepliesAfterRecovery[0]!.messageId)).toBe(
      'om_open_disk_fail'
    )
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
        if (strictFlushCalls === 3) {
          rmSync(statePath, { force: true })
          mkdirSync(statePath)
        }
      }
      return realFlush(options)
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
    await vi.waitFor(() => expect(strictFlushCalls).toBeGreaterThanOrEqual(4))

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
})
