// Real-disk restart durability tests for main_chat Lark group replies using real SQLite outbox + LarkStateStore.
import { mkdirSync, mkdtempSync, rmdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { makeTestBot } from './__tests__/lark-test-bot'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import {
  enqueueFilledJournalConnectorReply,
  sentJournalConnectorReplies
} from '../native-chat/agent-session-journal/connector-replies/journal-connector-replies'
import {
  readJournalConnectorReplies,
  readOwedJournalConnectorReplies
} from '../native-chat/agent-session-journal/connector-replies/journal-connector-replies-read'
import { migrateJournalDomainSchema } from '../native-chat/agent-session-journal/database/journal-domain-schema'
import Database from '../sqlite/sync-database'
import type { FakeLarkAppConfig } from './__tests__/fake-lark-http-types'
import { FakeLarkServer } from './__tests__/fake-lark-server'
import {
  flushMainChatDelivery,
  getMainChatDeliveryProgress,
  resumeMainChatDeliveryFlush
} from './lark-answer-delivery'
import { LarkHostService } from './lark-host-service'
import { larkConversationExternalId, larkReplyAccount } from './lark-message-text'
import { LarkApiError, LarkRestClient } from './lark-rest-client'
import { LarkStateStore } from './lark-state-store'

const APP_ID = 'cli_a1b2c3d4e5f60902'
const BOT_OPEN_ID = 'ou_bot_restart'
const CHAT_ID = 'oc_grp_restart'
const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')
const LONG_MARKDOWN = `${'Detailed restart analysis line.\n'.repeat(1_200)}End.`

function openDiskOutbox(dbPath: string): {
  db: Database.Database
  journal: ConnectorReplyJournal
  countOwed: () => number
} {
  const db = new Database(dbPath)
  migrateJournalDomainSchema(db)
  const account = larkReplyAccount(APP_ID)
  const journal: ConnectorReplyJournal = {
    read: async (sessionId) =>
      readJournalConnectorReplies(db).filter(
        (row) => sessionId === undefined || row.sessionId === sessionId
      ),
    readOwed: async (acct, after, limit) => readOwedJournalConnectorReplies(db, acct, after, limit),
    fillOutcomes: async () => true,
    enqueueFilled: async (row) => enqueueFilledJournalConnectorReply(db, row),
    sent: async (keys) => sentJournalConnectorReplies(db, keys, 1_700_000_003_000)
  }
  return {
    db,
    journal,
    countOwed: () => readOwedJournalConnectorReplies(db, account, null, 50).length
  }
}

describe('Lark main_chat real-disk restart durability and pre-flush parentId recovery', () => {
  let dir = ''
  let server: FakeLarkServer | null = null
  let appConfig: FakeLarkAppConfig | null = null
  let service: LarkHostService | null = null
  let openDbs: Database.Database[] = []
  let previousSecretStore: PropertyDescriptor | undefined
  let unhandledRejections: unknown[] = []
  let onUnhandledRejection: ((reason: unknown) => void) | null = null

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'lark-main-chat-restart-'))
    openDbs = []
    unhandledRejections = []
    onUnhandledRejection = (reason: unknown) => {
      unhandledRejections.push(reason)
    }
    process.on('unhandledRejection', onUnhandledRejection)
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
      appSecret: 'sec_rst',
      botOpenId: BOT_OPEN_ID,
      botName: 'RestartBot',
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
    for (const db of openDbs.splice(0)) {
      try {
        db.close()
      } catch {
        // Already closed during simulated crash/restart.
      }
    }
    if (server) {
      await server.close()
      server = null
    }
    rmSync(dir, { recursive: true, force: true })
    if (onUnhandledRejection) {
      process.off('unhandledRejection', onUnhandledRejection)
      onUnhandledRejection = null
    }
    expect(unhandledRejections).toEqual([])
  })

  async function bootFreshInstance(options?: {
    seedCredential?: boolean
    linkedExternalIds?: string[]
    botPaused?: boolean
    now?: () => number
    onSend?: (deliveryId: string, externalId: string) => Promise<void> | void
  }) {
    const bot = makeTestBot({
      id: 'bot-restart',
      name: 'RestartBot',
      paused: options?.botPaused ?? false,
      larkGroupReplyMode: 'main_chat',
      members: [
        {
          id: CHAT_ID,
          name: 'Restart Group',
          kind: 'group',
          source: 'lark',
          workspaceId: APP_ID
        }
      ]
    })
    const outbox = openDiskOutbox(join(dir, 'journal.db'))
    openDbs.push(outbox.db)
    const linked = new Set<string>(options?.linkedExternalIds ?? [])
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
      replyJournal: () => outbox.journal,
      getBots: () => [bot],
      isEnabled: () => true,
      outboxRetryBaseMs: 25,
      ...(options?.now ? { now: options.now } : {})
    })
    service = host
    if (options?.seedCredential) {
      await host.credentialStore.saveApp({
        botId: bot.id,
        appId: APP_ID,
        appSecret: 'sec_rst',
        region: 'feishu',
        botOpenId: BOT_OPEN_ID,
        botName: 'RestartBot',
        ownerOpenId: 'ou_owner'
      })
    }
    await host.start()
    await server!.waitForClient(APP_ID)
    return { host, outbox, deliveries }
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
          ? { mentions: [{ key: '@_user_1', id: { open_id: BOT_OPEN_ID }, name: 'RestartBot' }] }
          : {}),
        ...extra
      }
    })
  }

  async function enqueueLongAnswer(
    outbox: ReturnType<typeof openDiskOutbox>,
    host: LarkHostService,
    openId: string
  ) {
    const externalId = larkConversationExternalId(APP_ID, openId)
    await outbox.journal.enqueueFilled!({
      account: larkReplyAccount(APP_ID),
      deliveryId: openId,
      conversation: { source: 'lark', externalId },
      sessionId: `sess_${externalId}`,
      prose: LONG_MARKDOWN,
      filledAt: 1_700_000_002_000
    })
    host.repliesFilled()
    return externalId
  }

  async function readDiskState(statePath: string) {
    const store = new LarkStateStore(statePath)
    try {
      await store.load()
      return store
    } finally {
      store.close()
    }
  }

  it('post-flush crash + real restart transient retry finishes attachment without re-uploading or re-sending preview card (even without server UUID dedupe)', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const first = await bootFreshInstance({ seedCredential: true })
    const statePath = first.host.stateStore.path

    await pushGroup('om_post_trans', '@_user_1 long report', {
      root_id: 'om_earlier',
      parent_id: 'om_earlier'
    })
    await vi.waitFor(() => expect(first.deliveries).toHaveLength(1))
    await first.host.stateStore.flush()

    const fileStarted = Promise.withResolvers<void>()
    const realReply = LarkRestClient.prototype.replyMessage
    let crashFirstFile = true
    const replySpy = vi
      .spyOn(LarkRestClient.prototype, 'replyMessage')
      .mockImplementation(async function (this: LarkRestClient, input) {
        if (input.msgType === 'file' && crashFirstFile) {
          crashFirstFile = false
          fileStarted.resolve()
          throw new Error('simulated process exit before file post')
        }
        return realReply.call(this, input)
      })

    const extId = await enqueueLongAnswer(first.outbox, first.host, 'om_post_trans')
    await fileStarted.promise

    // Abruptly crash Host 1 and close SQLite outbox without extra flush.
    first.host.stop()
    first.outbox.db.close()
    service = null

    // Verify durable disk state before restart: outbox still owes row; preview + checkpoint are on disk.
    const beforeDisk = await readDiskState(statePath)
    const previewId = server!.ops.find(
      (op) => op.kind === 'reply' && op.uuid === 'om_post_trans:card'
    )!.messageId
    expect(beforeDisk.findThread(APP_ID, { replyMessageId: previewId })?.threadId).toBe(
      'om_post_trans'
    )
    expect(
      beforeDisk.findThread(APP_ID, { threadId: 'om_post_trans' })?.pendingPreviews?.om_post_trans
        ?.cardMessageId
    ).toBe(previewId)

    // Remove server-side UUID history to prove restart does not rely on server UUID deduplication.
    server!.ops.length = 0

    // Boot completely fresh Host 2 + fresh SQLite outbox + fresh LarkStateStore (empty WeakMap).
    const second = await bootFreshInstance({ linkedExternalIds: [extId] })
    expect(second.outbox.countOwed()).toBe(1)
    second.host.repliesFilled()
    await vi.waitFor(() => expect(second.outbox.countOwed()).toBe(0))

    // Direct replyMessage call counts across BOTH processes: preview sent exactly once, upload once.
    const cardCalls = replySpy.mock.calls.filter(([input]) => input.uuid === 'om_post_trans:card')
    const fileCalls = replySpy.mock.calls.filter(([input]) => input.uuid === 'om_post_trans:file')
    expect(cardCalls).toHaveLength(1)
    expect(fileCalls).toHaveLength(2)
    expect(server!.uploads).toHaveLength(1)

    const fileMsgId = server!.ops.find(
      (op) => op.kind === 'reply' && op.uuid === 'om_post_trans:file'
    )!.messageId
    const afterDisk = await readDiskState(statePath)
    expect(afterDisk.findThread(APP_ID, { replyMessageId: previewId })?.threadId).toBe(
      'om_post_trans'
    )
    expect(afterDisk.findThread(APP_ID, { replyMessageId: fileMsgId })?.threadId).toBe(
      'om_post_trans'
    )
    expect(
      afterDisk.findThread(APP_ID, { threadId: 'om_post_trans' })?.pendingPreviews
    ).toBeUndefined()

    // ParentId-only follow-ups (inherited root_id='om_earlier', no @mention) route back without getMessage.
    const getMsgsBefore = server!.getMessageRequests.length
    await pushGroup(
      'om_follow_preview',
      'question about preview',
      { parent_id: previewId, root_id: 'om_earlier' },
      false
    )
    await pushGroup(
      'om_follow_file',
      'question about file',
      { parent_id: fileMsgId, root_id: 'om_earlier' },
      false
    )
    await vi.waitFor(() => expect(second.deliveries).toHaveLength(2))
    expect(second.deliveries).toEqual([
      { kind: 'send', externalId: extId, deliveryId: 'om_follow_preview' },
      { kind: 'send', externalId: extId, deliveryId: 'om_follow_file' }
    ])
    expect(server!.getMessageRequests).toHaveLength(getMsgsBefore)
  })

  it('post-flush crash + real restart permanent file refusal with transient disk error defers ack and preserves preview without re-sending', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const first = await bootFreshInstance({ seedCredential: true })
    const statePath = first.host.stateStore.path

    await pushGroup('om_post_perm', '@_user_1 long report perm', {
      root_id: 'om_earlier',
      parent_id: 'om_earlier'
    })
    await vi.waitFor(() => expect(first.deliveries).toHaveLength(1))
    await first.host.stateStore.flush()

    const fileStarted = Promise.withResolvers<void>()
    const realReply = LarkRestClient.prototype.replyMessage
    let mode: 'crash' | 'permanent' = 'crash'
    const replySpy = vi
      .spyOn(LarkRestClient.prototype, 'replyMessage')
      .mockImplementation(async function (this: LarkRestClient, input) {
        if (input.msgType === 'file') {
          if (mode === 'crash') {
            mode = 'permanent'
            fileStarted.resolve()
            throw new Error('simulated abrupt crash')
          }
          throw new LarkApiError({
            path: `/open-apis/im/v1/messages/${input.messageId}/reply`,
            httpStatus: 400,
            code: 230001,
            apiMessage: 'invalid file message'
          })
        }
        return realReply.call(this, input)
      })

    const extId = await enqueueLongAnswer(first.outbox, first.host, 'om_post_perm')
    await fileStarted.promise
    const previewId = server!.ops.find(
      (op) => op.kind === 'reply' && op.uuid === 'om_post_perm:card'
    )!.messageId

    first.host.stop()
    first.outbox.db.close()
    service = null

    // Install strict-flush fault BEFORE Host 2 connects so auto-drain on WS connect hits it.
    const realFlush = LarkStateStore.prototype.flush
    let strictFlushes = 0
    vi.spyOn(LarkStateStore.prototype, 'flush').mockImplementation(async function (
      this: LarkStateStore,
      opts
    ) {
      if (opts?.throwOnError) {
        strictFlushes += 1
        if (strictFlushes === 1) {
          rmSync(statePath, { force: true })
          mkdirSync(statePath)
        }
      }
      return realFlush.call(this, opts)
    })

    const second = await bootFreshInstance({ linkedExternalIds: [extId] })
    second.host.repliesFilled()
    await vi.waitFor(() => expect(strictFlushes).toBeGreaterThanOrEqual(2))

    // Disk broken -> outbox stays unacked and neither preview nor file is retried.
    expect(second.outbox.countOwed()).toBe(1)
    expect(replySpy.mock.calls.filter(([i]) => i.uuid === 'om_post_perm:card')).toHaveLength(1)
    expect(replySpy.mock.calls.filter(([i]) => i.uuid === 'om_post_perm:file')).toHaveLength(2)

    rmdirSync(statePath)
    await vi.waitFor(() => expect(second.outbox.countOwed()).toBe(0))
    expect(replySpy.mock.calls.filter(([i]) => i.uuid === 'om_post_perm:card')).toHaveLength(1)
    expect(replySpy.mock.calls.filter(([i]) => i.uuid === 'om_post_perm:file')).toHaveLength(2)

    await pushGroup(
      'om_follow_post_perm',
      'still routes by parentId',
      { parent_id: previewId, root_id: 'om_earlier' },
      false
    )
    await vi.waitFor(() => expect(second.deliveries).toHaveLength(1))
    expect(second.deliveries[0]).toEqual({
      kind: 'send',
      externalId: extId,
      deliveryId: 'om_follow_post_perm'
    })
  })

  it('pre-flush crash + real restart permanent upload refusal recovers parentId-only follow-up via getMessage and fails closed on non-own or unreadable parents', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const first = await bootFreshInstance({ seedCredential: true })
    const statePath = first.host.stateStore.path

    await pushGroup('om_pre_perm', '@_user_1 pre-flush crash report', {
      root_id: 'om_earlier',
      parent_id: 'om_earlier'
    })
    await vi.waitFor(() => expect(first.deliveries).toHaveLength(1))
    await first.host.stateStore.flush()

    // Simulate host crash AFTER Feishu publishes preview card, BEFORE disk flush writes previewId.
    const crashPoint = Promise.withResolvers<void>()
    let sawPreviewReply = false
    let stopping = false
    const realReply = LarkRestClient.prototype.replyMessage
    const replySpy = vi
      .spyOn(LarkRestClient.prototype, 'replyMessage')
      .mockImplementation(async function (this: LarkRestClient, input) {
        const res = await realReply.call(this, input)
        if (input.uuid === 'om_pre_perm:card') {
          sawPreviewReply = true
        }
        return res
      })
    vi.spyOn(first.host.stateStore, 'flush').mockImplementation(async () => {
      if (sawPreviewReply && !stopping) {
        crashPoint.resolve()
        throw new Error('simulated process death before snapshot write')
      }
    })

    const extId = await enqueueLongAnswer(first.outbox, first.host, 'om_pre_perm')
    await crashPoint.promise
    const previewId = server!.ops.find(
      (op) => op.kind === 'reply' && op.uuid === 'om_pre_perm:card'
    )!.messageId
    expect(previewId).toBeTruthy()

    // Register Feishu's stored reply metadata for previewId and a non-own human reply.
    appConfig!.messagesById![previewId] = [
      {
        message_id: previewId,
        chat_id: CHAT_ID,
        parent_id: 'om_pre_perm',
        root_id: 'om_earlier',
        msg_type: 'interactive',
        sender: { id: APP_ID, sender_type: 'app' },
        body: { content: JSON.stringify({ title: 'Summary preview' }) }
      }
    ]
    appConfig!.messagesById!['om_human_side_reply'] = [
      {
        message_id: 'om_human_side_reply',
        chat_id: CHAT_ID,
        parent_id: 'om_pre_perm',
        root_id: 'om_earlier',
        msg_type: 'text',
        sender: { id: 'ou_owner', sender_type: 'user' },
        body: { content: JSON.stringify({ text: 'Human comment' }) }
      }
    ]

    // Kill Host 1 WITHOUT letting stateStore flush previewId to disk, and close SQLite outbox.
    stopping = true
    first.host.stop()
    first.outbox.db.close()
    service = null
    replySpy.mockRestore()

    // Prove previewId truly NEVER reached disk before crash.
    const diskAfterCrash = await readDiskState(statePath)
    expect(diskAfterCrash.findThread(APP_ID, { replyMessageId: previewId })).toBeNull()
    expect(
      diskAfterCrash.findThread(APP_ID, { threadId: 'om_pre_perm' })?.pendingPreviews
    ).toBeUndefined()

    // Restart Host 2 while uploadFile is now permanently refused (230001).
    const uploadSpy = vi.spyOn(LarkRestClient.prototype, 'uploadFile').mockRejectedValue(
      new LarkApiError({
        path: '/open-apis/im/v1/files',
        httpStatus: 400,
        code: 230001,
        apiMessage: 'invalid file upload'
      })
    )
    const second = await bootFreshInstance({ linkedExternalIds: [extId] })
    expect(second.outbox.countOwed()).toBe(1)
    second.host.repliesFilled()
    await vi.waitFor(() => expect(second.outbox.countOwed()).toBe(0))
    expect(uploadSpy).toHaveBeenCalledTimes(1)
    // Outbox marked done while previewId is still absent from local disk.
    expect(second.host.stateStore.findThread(APP_ID, { replyMessageId: previewId })).toBeNull()

    // Follow-up referencing ONLY parent_id=previewId (inherited root_id='om_earlier', no @mention) recovers!
    const getsBefore = server!.getMessageRequests.length
    await pushGroup(
      'om_follow_recovered_1',
      'continue from unpersisted preview',
      { parent_id: previewId, root_id: 'om_earlier' },
      false
    )
    await vi.waitFor(() => expect(second.deliveries).toHaveLength(1))
    expect(second.deliveries[0]).toEqual({
      kind: 'send',
      externalId: extId,
      deliveryId: 'om_follow_recovered_1'
    })
    expect(server!.getMessageRequests.length - getsBefore).toBe(1)
    // Self-healed into stateStore -> second reply needs ZERO extra getMessage calls and persists to disk.
    await second.host.stateStore.flush()
    expect(
      (await readDiskState(statePath)).findThread(APP_ID, { replyMessageId: previewId })?.threadId
    ).toBe('om_pre_perm')

    await pushGroup(
      'om_follow_recovered_2',
      'second follow-up hits local state',
      { parent_id: previewId, root_id: 'om_earlier' },
      false
    )
    await vi.waitFor(() => expect(second.deliveries).toHaveLength(2))
    expect(server!.getMessageRequests.length - getsBefore).toBe(1)

    // Non-own human reply referencing om_pre_perm is NOT hijacked.
    await pushGroup(
      'om_reply_to_human',
      'chatting with human',
      { parent_id: 'om_human_side_reply', root_id: 'om_earlier' },
      false
    )
    // API boundary: unreadable parent (e.g. missing group_msg permission 230027) fails closed cleanly.
    appConfig!.getMessageError = { httpStatus: 403, code: 230027, msg: 'no permission' }
    await pushGroup(
      'om_reply_unreadable_preview',
      'reply when getMessage denied',
      { parent_id: 'om_unreadable_preview', root_id: 'om_earlier' },
      false
    )
    await vi.waitFor(() =>
      expect(server!.getMessageRequests.some((r) => r.messageId === 'om_unreadable_preview')).toBe(
        true
      )
    )
    expect(second.deliveries).toHaveLength(2)
  })

  it('retains 505+ awaitingFlush progress entries under disk failure and recovers without extra replyMessage calls', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const replySpy = vi.spyOn(LarkRestClient.prototype, 'replyMessage')
    const statePath = join(dir, 'eviction-505.json')
    const store = new LarkStateStore(statePath)
    try {
      await store.load()
      store.upsertThread({
        appId: APP_ID,
        threadId: 'om_root_505',
        rootMessageId: 'om_root_505',
        chatId: CHAT_ID,
        botId: 'bot-restart',
        replyMode: 'main_chat'
      })
      mkdirSync(statePath)
      for (let i = 0; i < 505; i += 1) {
        store.recordThreadReplyMessage(APP_ID, 'om_root_505', `om_card_${i}`)
        await expect(flushMainChatDelivery(store, `${APP_ID}\0delivery_${i}`)).rejects.toThrow()
      }
      expect(getMainChatDeliveryProgress(store, `${APP_ID}\0delivery_0`)?.awaitingFlush).toBe(true)
      expect(getMainChatDeliveryProgress(store, `${APP_ID}\0delivery_504`)?.awaitingFlush).toBe(
        true
      )

      rmdirSync(statePath)
      expect(await resumeMainChatDeliveryFlush(store, `${APP_ID}\0delivery_0`)).toBe(true)
      expect(await resumeMainChatDeliveryFlush(store, `${APP_ID}\0delivery_504`)).toBe(true)
      expect(replySpy).not.toHaveBeenCalled()

      const reloaded = await readDiskState(statePath)
      expect(reloaded.findThread(APP_ID, { replyMessageId: 'om_card_0' })?.threadId).toBe(
        'om_root_505'
      )
      expect(reloaded.findThread(APP_ID, { replyMessageId: 'om_card_504' })?.threadId).toBe(
        'om_root_505'
      )
    } finally {
      store.close()
    }
  })

  it('pre-flush crash + real restart transient retry finishes delivery without premature ack and still recovers replies to the earlier unpersisted preview', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const first = await bootFreshInstance({ seedCredential: true })
    const statePath = first.host.stateStore.path

    await pushGroup('om_pre_trans', '@_user_1 pre-flush transient report', {
      root_id: 'om_earlier',
      parent_id: 'om_earlier'
    })
    await vi.waitFor(() => expect(first.deliveries).toHaveLength(1))
    await first.host.stateStore.flush()

    const crashPoint = Promise.withResolvers<void>()
    let sawPreviewReply = false
    let stopping = false
    const realReply = LarkRestClient.prototype.replyMessage
    const replySpy = vi
      .spyOn(LarkRestClient.prototype, 'replyMessage')
      .mockImplementation(async function (this: LarkRestClient, input) {
        const res = await realReply.call(this, input)
        if (input.uuid === 'om_pre_trans:card') {
          sawPreviewReply = true
        }
        return res
      })
    vi.spyOn(first.host.stateStore, 'flush').mockImplementation(async () => {
      if (sawPreviewReply && !stopping) {
        crashPoint.resolve()
        throw new Error('simulated process death before snapshot write')
      }
    })

    const extId = await enqueueLongAnswer(first.outbox, first.host, 'om_pre_trans')
    await crashPoint.promise
    const preCrashPreviewId = server!.ops.find(
      (op) => op.kind === 'reply' && op.uuid === 'om_pre_trans:card'
    )!.messageId
    appConfig!.messagesById![preCrashPreviewId] = [
      {
        message_id: preCrashPreviewId,
        chat_id: CHAT_ID,
        parent_id: 'om_pre_trans',
        root_id: 'om_earlier',
        msg_type: 'interactive',
        sender: { id: APP_ID, sender_type: 'app' },
        body: { content: JSON.stringify({ title: 'Pre-crash preview' }) }
      }
    ]

    stopping = true
    first.host.stop()
    first.outbox.db.close()
    service = null

    // Confirm nothing reached disk before crash, and clear server UUID table (do not assume provider dedupe).
    expect(
      (await readDiskState(statePath)).findThread(APP_ID, { replyMessageId: preCrashPreviewId })
    ).toBeNull()
    server!.ops.length = 0

    const second = await bootFreshInstance({ linkedExternalIds: [extId] })
    expect(second.outbox.countOwed()).toBe(1)
    second.host.repliesFilled()
    await vi.waitFor(() => expect(second.outbox.countOwed()).toBe(0))

    // Honest pre-flush boundary: without disk checkpoint, restart sends card once more (total 2 direct calls).
    expect(replySpy.mock.calls.filter(([i]) => i.uuid === 'om_pre_trans:card')).toHaveLength(2)
    expect(replySpy.mock.calls.filter(([i]) => i.uuid === 'om_pre_trans:file')).toHaveLength(1)

    // Replies to the earlier pre-crash preview still route back to om_pre_trans via getMessage self-healing.
    await pushGroup(
      'om_follow_pre_trans',
      'reply to earlier preview',
      { parent_id: preCrashPreviewId, root_id: 'om_earlier' },
      false
    )
    await vi.waitFor(() => expect(second.deliveries).toHaveLength(1))
    expect(second.deliveries[0]).toEqual({
      kind: 'send',
      externalId: extId,
      deliveryId: 'om_follow_pre_trans'
    })
  })

  it('blocks file attachment until preview checkpoint flush succeeds, including across in-memory resumePreview retries', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const inst = await bootFreshInstance({ seedCredential: true })
    const statePath = inst.host.stateStore.path

    await pushGroup('om_ckpt_barrier', '@_user_1 checkpoint barrier test', {
      root_id: 'om_earlier',
      parent_id: 'om_earlier'
    })
    await vi.waitFor(() => expect(inst.deliveries).toHaveLength(1))
    await inst.host.stateStore.flush()

    // Break disk as soon as the preview card reply succeeds, before onPreviewSent flushes.
    const realReply = LarkRestClient.prototype.replyMessage
    const replySpy = vi
      .spyOn(LarkRestClient.prototype, 'replyMessage')
      .mockImplementation(async function (this: LarkRestClient, input) {
        const res = await realReply.call(this, input)
        if (input.uuid === 'om_ckpt_barrier:card') {
          rmSync(statePath, { force: true })
          mkdirSync(statePath)
        }
        return res
      })

    const realFlush = inst.host.stateStore.flush.bind(inst.host.stateStore)
    let failedStrictFlushes = 0
    vi.spyOn(inst.host.stateStore, 'flush').mockImplementation(async (opts) => {
      try {
        return await realFlush(opts)
      } catch (err) {
        if (opts?.throwOnError) {
          failedStrictFlushes += 1
        }
        throw err
      }
    })

    await enqueueLongAnswer(inst.outbox, inst.host, 'om_ckpt_barrier')
    // Wait for BOTH the initial onPreviewSent failure AND at least one in-memory resumePreview retry while disk is still broken.
    await vi.waitFor(() => expect(failedStrictFlushes).toBeGreaterThanOrEqual(2))

    // Neither initial attempt nor in-memory retry may post :file or re-send :card while checkpoint disk write fails.
    expect(replySpy.mock.calls.filter(([i]) => i.uuid === 'om_ckpt_barrier:card')).toHaveLength(1)
    expect(replySpy.mock.calls.filter(([i]) => i.uuid === 'om_ckpt_barrier:file')).toHaveLength(0)
    expect(server!.uploads).toHaveLength(1)
    expect(inst.outbox.countOwed()).toBe(1)

    // Restore disk -> retry flushes checkpoint durably, then posts :file exactly once without re-uploading or re-sending card.
    rmdirSync(statePath)
    await vi.waitFor(() => expect(inst.outbox.countOwed()).toBe(0))
    expect(replySpy.mock.calls.filter(([i]) => i.uuid === 'om_ckpt_barrier:card')).toHaveLength(1)
    expect(replySpy.mock.calls.filter(([i]) => i.uuid === 'om_ckpt_barrier:file')).toHaveLength(1)
    expect(server!.uploads).toHaveLength(1)
  })

  it('LarkStateStore.close absorbs real disk write failure without emitting unhandledRejection', async () => {
    const closePath = join(dir, 'close-reject.json')
    const store = new LarkStateStore(closePath)
    await store.load()
    store.upsertThread({
      appId: APP_ID,
      threadId: 'om_close_t',
      rootMessageId: 'om_close_t',
      chatId: CHAT_ID,
      botId: 'bot-restart',
      replyMode: 'main_chat'
    })
    rmSync(closePath, { force: true })
    mkdirSync(closePath)
    try {
      store.close()
      await expect(store.flush({ throwOnError: true })).rejects.toThrow()
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(unhandledRejections).toEqual([])
    } finally {
      rmdirSync(closePath)
    }
  })
})
