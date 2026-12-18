// Resilience, fencing, malformed-response, and deadline regression tests for Feishu/Lark merge_forward.
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ConnectorAsker } from '../../shared/connectors/connector-cloud-contract'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { makeTestBot } from '../bots/bot.test-fixture'
import { ConversationChain } from '../external-conversations/external-conversation-chain'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { AgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store'
import { setAgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { FakeLarkServer } from './__tests__/fake-lark-server'
import { LarkHostService } from './lark-host-service'
import { prepareLarkMergeForwardMessage } from './lark-merge-forward'
import { expandLarkHistoryMergeForwards } from './lark-merge-forward-history'
import { LarkRestClient } from './lark-rest-client'
import { LarkStateStore } from './lark-state-store'

const APP_SCOUT = 'cli_f4a9b2c1d8e70002'
const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...Array(32).fill(7)])
const PDF = Buffer.from('%PDF-1.7 forwarded spec')

function makeAppCredential(botId: string) {
  return {
    appId: APP_SCOUT,
    botId,
    appSecret: 'sec',
    region: 'feishu' as const,
    botOpenId: 'ou_bot_scout',
    ownerOpenId: 'ou_owner_lin',
    ownerName: 'Lin',
    installationId: 'inst_1',
    updatedAt: '2026-12-18T00:00:00.000Z'
  }
}

describe('Lark merge_forward resilience and deadline fencing', () => {
  let dir = ''
  let storeDir = ''
  let server: FakeLarkServer | null = null
  let service: LarkHostService | null = null
  let previousSecretStore: PropertyDescriptor | undefined

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'lark-merge-fwd-res-'))
    storeDir = mkdtempSync(join(tmpdir(), 'lark-merge-fwd-res-store-'))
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
    setAgentSessionAttachmentStore(null)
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
    rmSync(storeDir, { recursive: true, force: true })
  })

  async function boot() {
    const messagesById: Record<string, Record<string, unknown>[]> = {}
    const getMessageDelayMs: Record<string, number> = {}
    server = new FakeLarkServer()
    server.registerApp({
      appId: APP_SCOUT,
      appSecret: 'sec_lark_merge_1',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout',
      messagesById,
      getMessageDelayMs
    })
    await server.start()

    const store = new AgentSessionAttachmentStore(storeDir, { hasSession: () => true })
    setAgentSessionAttachmentStore(store)

    const bot = makeTestBot({
      id: 'bot-scout',
      name: 'Scout',
      members: [{ id: 'ou_member_kai', name: 'Kai', source: 'lark', workspaceId: APP_SCOUT }]
    })
    const linked = new Set<string>()
    const deliveries: {
      externalId: string
      text: string
      images?: readonly string[]
      asker?: ConnectorAsker
    }[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test seam captures start/send deliveries.
    const seam = {
      watch: () => () => {},
      linkedChat: (key: { externalId: string }) =>
        linked.has(key.externalId) ? { sessionId: `sess_${key.externalId}` } : null,
      start: async (
        _host: unknown,
        key: { externalId: string },
        _deliveryId: string,
        input: { prompt: string; images?: readonly string[]; asker?: ConnectorAsker }
      ) => {
        linked.add(key.externalId)
        deliveries.push({
          externalId: key.externalId,
          text: input.prompt,
          images: input.images,
          asker: input.asker
        })
        return { conversation: key, initial: { outcome: 'accepted' as const } }
      },
      send: async (
        _host: unknown,
        key: { externalId: string },
        _deliveryId: string,
        msg: { text: string; images?: readonly string[]; asker?: ConnectorAsker }
      ) => {
        deliveries.push({
          externalId: key.externalId,
          text: msg.text,
          images: msg.images,
          asker: msg.asker
        })
        return { outcome: 'accepted' as const }
      }
    } as unknown as ExternalConversationSeam

    service = new LarkHostService({
      userDataPath: dir,
      domainOverride: server.baseUrl,
      seam: () => seam,
      host: () => ({}),
      getBots: () => [bot],
      isEnabled: () => true
    })
    await service.credentialStore.saveApp({
      botId: bot.id,
      appId: APP_SCOUT,
      appSecret: 'sec_lark_merge_1',
      region: 'feishu',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout',
      ownerOpenId: 'ou_owner_lin',
      ownerName: 'Lin'
    })
    await service.start()
    await server.waitForClient(APP_SCOUT)
    return { server, deliveries, messagesById, getMessageDelayMs }
  }

  it('keeps a quoted stub for sticker-only forwards and mixed sticker + failed/saved attachments', async () => {
    const { server: srv, deliveries, messagesById } = await boot()

    messagesById.om_fwd_sticker_only = [
      {
        message_id: 'om_fwd_sticker_only',
        msg_type: 'merge_forward',
        create_time: '1700000010000',
        body: { content: 'Merged and Forwarded Message' }
      },
      {
        message_id: 'om_child_stk',
        upper_message_id: 'om_fwd_sticker_only',
        msg_type: 'sticker',
        create_time: '1700000001000',
        sender: { id: 'ou_member_kai', sender_type: 'user' },
        body: { content: JSON.stringify({ file_key: 'stk_v2_1' }) }
      }
    ]
    await srv.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_owner_lin' }, sender_type: 'user' },
      message: {
        message_id: 'om_fwd_sticker_only',
        chat_id: 'oc_dm_lin',
        chat_type: 'p2p',
        message_type: 'merge_forward',
        content: 'Merged and Forwarded Message'
      }
    })
    await vi.waitFor(() => expect(deliveries).toHaveLength(1))
    expect(deliveries[0]!.asker?.context).toEqual([
      { kind: 'earlier', userId: 'ou_member_kai', name: 'Kai', text: '[unsupported: sticker]' }
    ])

    messagesById.om_fwd_mixed_stk = [
      {
        message_id: 'om_fwd_mixed_stk',
        msg_type: 'merge_forward',
        create_time: '1700000020000',
        body: { content: 'Merged and Forwarded Message' }
      },
      {
        message_id: 'om_child_mixed_1',
        upper_message_id: 'om_fwd_mixed_stk',
        msg_type: 'sticker',
        create_time: '1700000011000',
        sender: { id: 'ou_member_kai', sender_type: 'user' },
        body: { content: JSON.stringify({ file_key: 'stk_v2_2' }) }
      },
      {
        message_id: 'om_child_mixed_2',
        upper_message_id: 'om_fwd_mixed_stk',
        msg_type: 'image',
        create_time: '1700000012000',
        sender: { id: 'ou_member_kai', sender_type: 'user' },
        body: { content: JSON.stringify({ image_key: 'img_v2_missing_mixed' }) }
      },
      {
        message_id: 'om_child_mixed_3',
        upper_message_id: 'om_fwd_mixed_stk',
        msg_type: 'file',
        create_time: '1700000013000',
        sender: { id: 'ou_owner_lin', sender_type: 'user' },
        body: { content: JSON.stringify({ file_key: 'file_v2_ok', file_name: 'ok.pdf' }) }
      }
    ]
    srv.addResource('om_child_mixed_3', 'file_v2_ok', {
      bytes: PDF,
      contentType: 'application/pdf'
    })

    await srv.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_owner_lin' }, sender_type: 'user' },
      message: {
        message_id: 'om_fwd_mixed_stk',
        chat_id: 'oc_dm_lin',
        chat_type: 'p2p',
        message_type: 'merge_forward',
        content: 'Merged and Forwarded Message'
      }
    })
    await vi.waitFor(() => expect(deliveries).toHaveLength(2))
    const mixedContext = deliveries[1]!.asker?.context ?? []
    expect(mixedContext[0]).toMatchObject({ text: '[unsupported: sticker]' })
    expect(mixedContext[1]).toMatchObject({
      text: expect.stringContaining('not attached: could not be downloaded')
    })
    expect(mixedContext[2]).toMatchObject({
      text: expect.stringContaining('[file: ok.pdf')
    })
  })

  it('fences in-flight merge_forward lookup, attachment staging, and queued DMs when disconnecting the app', async () => {
    const { server: srv, deliveries, messagesById, getMessageDelayMs } = await boot()

    messagesById.om_fwd_disconnect = [
      {
        message_id: 'om_fwd_disconnect',
        msg_type: 'merge_forward',
        create_time: '1700000010000',
        body: { content: 'Merged and Forwarded Message' }
      },
      {
        message_id: 'om_disc_img',
        upper_message_id: 'om_fwd_disconnect',
        msg_type: 'image',
        create_time: '1700000001000',
        sender: { id: 'ou_member_kai', sender_type: 'user' },
        body: { content: JSON.stringify({ image_key: 'img_v2_should_not_stage' }) }
      }
    ]
    srv.addResource('om_disc_img', 'img_v2_should_not_stage', {
      bytes: PNG,
      contentType: 'image/png'
    })
    getMessageDelayMs.om_fwd_disconnect = 250

    await srv.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_owner_lin' }, sender_type: 'user' },
      message: {
        message_id: 'om_fwd_disconnect',
        chat_id: 'oc_dm_lin',
        chat_type: 'p2p',
        message_type: 'merge_forward',
        content: 'Merged and Forwarded Message'
      }
    })
    await srv.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_owner_lin' }, sender_type: 'user' },
      message: {
        message_id: 'om_dm_queued_behind_disc',
        chat_id: 'oc_dm_lin',
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: 'queued follow-up' })
      }
    })

    await vi.waitFor(() => expect(srv.getMessageRequests).toHaveLength(1))
    await service!.disconnectApp(APP_SCOUT)
    // Wait past FakeLarkServer's 250ms getMessageDelayMs to prove aborted work does not resume.
    // ast-grep-ignore: test-no-real-time-wait -- FakeLarkServer uses real timers for delayed HTTP responses
    await new Promise((resolve) => setTimeout(resolve, 320))

    expect(deliveries).toEqual([])
    expect(srv.resourceRequests).toEqual([])
    expect(srv.ops).toEqual([])
    expect(readdirSync(storeDir)).toEqual([])
  })

  it('invalidates queued seam deliveries and router DMs when replacing an active connection in place', async () => {
    const messagesById: Record<string, Record<string, unknown>[]> = {
      om_fwd_in_place: [
        {
          message_id: 'om_fwd_in_place',
          msg_type: 'merge_forward',
          create_time: '1700000010000',
          body: { content: 'Merged and Forwarded Message' }
        },
        {
          message_id: 'om_fwd_in_place_img',
          upper_message_id: 'om_fwd_in_place',
          msg_type: 'image',
          create_time: '1700000009000',
          sender: { id: 'ou_owner_lin', sender_type: 'user' },
          body: { content: JSON.stringify({ image_key: 'img_in_place_1' }) }
        }
      ]
    }
    server = new FakeLarkServer()
    server.registerApp({
      appId: APP_SCOUT,
      appSecret: 'sec_v1',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout',
      messagesById
    })
    server.addResource('om_fwd_in_place_img', 'img_in_place_1', {
      bytes: PNG,
      contentType: 'image/png'
    })
    await server.start()

    const store = new AgentSessionAttachmentStore(storeDir, { hasSession: () => true })
    setAgentSessionAttachmentStore(store)

    const bot = makeTestBot({ id: 'bot-scout', name: 'Scout' })
    const chainAbort = new AbortController()
    const chain = new ConversationChain(chainAbort.signal)
    const delivered: { deliveryId: string; text: string }[] = []
    let releaseHead!: () => void
    let markHeadEntered!: () => void
    const headEntered = new Promise<void>((resolve) => {
      markHeadEntered = resolve
    })
    const headGate = new Promise<void>((resolve) => {
      releaseHead = resolve
    })
    const dmExternalId = `${APP_SCOUT}:oc_dm_lin`
    const headDone = chain.enqueue(dmExternalId, async () => {
      markHeadEntered()
      await headGate
      return { outcome: 'accepted' as const }
    })
    await headEntered

    let queuedInSeam!: () => void
    const seamQueued = new Promise<void>((resolve) => {
      queuedInSeam = resolve
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test seam exercises real ConversationChain signal abort on in-place reconnect.
    const seam = {
      watch: () => () => {},
      linkedChat: () => ({ sessionId: 'sess_dm_lin', bot: { kind: 'bot', botId: bot.id } }),
      start: async (
        _host: unknown,
        key: { externalId: string },
        deliveryId: string,
        input: { prompt: string },
        options?: { signal?: AbortSignal }
      ) => ({
        conversation: key,
        initial: await chain.enqueue(
          key.externalId,
          async () => {
            delivered.push({ deliveryId, text: input.prompt })
            return { outcome: 'accepted' as const }
          },
          options?.signal
        )
      }),
      send: async (
        _host: unknown,
        key: { externalId: string },
        deliveryId: string,
        msg: { text: string },
        options?: { signal?: AbortSignal }
      ) => {
        queuedInSeam()
        return chain.enqueue(
          key.externalId,
          async () => {
            delivered.push({ deliveryId, text: msg.text })
            return { outcome: 'accepted' as const }
          },
          options?.signal
        )
      }
    } as unknown as ExternalConversationSeam

    service = new LarkHostService({
      userDataPath: dir,
      domainOverride: server.baseUrl,
      seam: () => seam,
      host: () => ({}),
      getBots: () => [bot],
      isEnabled: () => true
    })
    await service.credentialStore.saveApp({
      botId: bot.id,
      appId: APP_SCOUT,
      appSecret: 'sec_v1',
      region: 'feishu',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout',
      ownerOpenId: 'ou_owner_lin',
      ownerName: 'Lin'
    })
    await service.start()
    await server.waitForClient(APP_SCOUT)

    // 1) Forwarded DM stages its image and queues behind the active lane head in ExternalConversationSeam.
    const fwdHandled = service.router.handleMessage({
      appId: APP_SCOUT,
      messageId: 'om_fwd_in_place',
      chatId: 'oc_dm_lin',
      chatType: 'p2p',
      msgType: 'merge_forward',
      content: 'Merged and Forwarded Message',
      senderOpenId: 'ou_owner_lin',
      senderType: 'user',
      mentions: []
    })
    await seamQueued
    expect(readdirSync(storeDir)).toHaveLength(1)

    // 2) A follow-up DM queues behind it in LarkRouter's per-chat queue under the old connection.
    const queuedDmHandled = service.router.handleMessage({
      appId: APP_SCOUT,
      messageId: 'om_dm_behind_in_place',
      chatId: 'oc_dm_lin',
      chatType: 'p2p',
      msgType: 'text',
      content: JSON.stringify({ text: 'stale queued DM' }),
      senderOpenId: 'ou_owner_lin',
      senderType: 'user',
      mentions: []
    })

    // Replace the active connection in place (same appId, rotated secret / updated owner).
    server.registerApp({
      appId: APP_SCOUT,
      appSecret: 'sec_v2',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout',
      messagesById
    })
    const replaced = await service.credentialStore.saveApp({
      botId: bot.id,
      appId: APP_SCOUT,
      appSecret: 'sec_v2',
      region: 'feishu',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout',
      ownerOpenId: 'ou_owner_lin',
      ownerName: 'Lin'
    })
    await service.connectApp(replaced)
    await server.waitForClient(APP_SCOUT)

    // Release the lane head; neither the queued forward nor the queued router DM may deliver.
    releaseHead()
    await Promise.all([headDone, fwdHandled, queuedDmHandled])

    expect(delivered).toEqual([])
    expect(readdirSync(storeDir)).toEqual([])
    chainAbort.abort('connectors_disabled')
  })

  it('rejects malformed HTTP 200 getMessage responses so history marks incomplete and inbound falls back', async () => {
    const bot = makeTestBot({ id: 'bot-scout', name: 'Scout' })
    const app = makeAppCredential(bot.id)
    const stateStore = new LarkStateStore(':memory:')
    const replyBodies: string[] = []
    let mode: 'html' | 'missing_items' | 'empty_valid' = 'html'
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input)
      if (url.endsWith('/open-apis/auth/v3/tenant_access_token/internal')) {
        return new Response(JSON.stringify({ code: 0, tenant_access_token: 'tok_1', expire: 7200 }))
      }
      if (url.includes('/reply')) {
        replyBodies.push(String(init?.body ?? ''))
        return new Response(JSON.stringify({ code: 0, data: { message_id: 'om_reply_1' } }))
      }
      if (mode === 'html') {
        return new Response('<html>502 gateway</html>', { status: 200 })
      }
      if (mode === 'missing_items') {
        return new Response(JSON.stringify({ code: 0, data: {} }), { status: 200 })
      }
      return new Response(
        JSON.stringify({
          code: 0,
          data: {
            items: [
              {
                message_id: 'om_empty_fwd',
                msg_type: 'merge_forward',
                body: { content: 'Merged and Forwarded Message' }
              }
            ]
          }
        }),
        { status: 200 }
      )
    }
    const client = new LarkRestClient({
      appId: APP_SCOUT,
      appSecret: 'sec',
      region: 'feishu',
      fetchImpl
    })

    vi.useFakeTimers()
    vi.setSystemTime(1_700_000_000_000)
    try {
      await expect(client.getMessage('om_bad_html')).rejects.toThrow(/missing data\.items/)
      const htmlHist = await expandLarkHistoryMergeForwards({
        entries: [
          {
            msg: { messageId: 'om_bad_html', msgType: 'merge_forward' },
            text: 'Merged and Forwarded Message'
          }
        ],
        client,
        app,
        bot,
        stateStore,
        names: new Map(),
        maxTotalChars: 2000,
        deadlineAt: 1_700_000_002_000,
        maxCount: 3
      })
      expect(htmlHist.incomplete).toBe(true)

      mode = 'missing_items'
      const inbound = await prepareLarkMergeForwardMessage({
        client,
        event: {
          appId: APP_SCOUT,
          messageId: 'om_bad_json',
          chatId: 'oc_dm_lin',
          chatType: 'p2p',
          msgType: 'merge_forward',
          content: 'Merged and Forwarded Message',
          senderOpenId: 'ou_owner_lin',
          senderType: 'user',
          mentions: []
        },
        app,
        bot,
        stateStore
      })
      expect(inbound?.text).toContain('could not be expanded: could not fetch messages')
      expect(
        replyBodies.some((b) => b.includes('Could not expand the merged-forwarded messages'))
      ).toBe(true)

      mode = 'empty_valid'
      const emptyHist = await expandLarkHistoryMergeForwards({
        entries: [
          {
            msg: { messageId: 'om_empty_fwd', msgType: 'merge_forward' },
            text: 'Merged and Forwarded Message'
          }
        ],
        client,
        app,
        bot,
        stateStore,
        names: new Map(),
        maxTotalChars: 2000,
        deadlineAt: 1_700_000_002_000,
        maxCount: 3
      })
      expect(emptyHist.incomplete).toBe(false)
    } finally {
      vi.useRealTimers()
      stateStore.close()
    }
  })

  it('enforces one forward lookup deadline across token fetch, refresh, and retry, and stops late history GETs', async () => {
    const bot = makeTestBot({ id: 'bot-scout', name: 'Scout' })
    const app = makeAppCredential(bot.id)
    const stateStore = new LarkStateStore(':memory:')

    vi.useFakeTimers()
    vi.setSystemTime(1_700_000_000_000)
    try {
      // 1) Token refresh exceeds remaining budget after token-expired GET -> no second GET is started.
      let tokenCalls = 0
      let getCalls = 0
      let releaseSlowToken!: () => void
      const slowTokenGate = new Promise<void>((resolve) => {
        releaseSlowToken = resolve
      })
      const client1 = new LarkRestClient({
        appId: APP_SCOUT,
        appSecret: 'sec',
        region: 'feishu',
        fetchImpl: async (input) => {
          const url = String(input)
          if (url.endsWith('/open-apis/auth/v3/tenant_access_token/internal')) {
            tokenCalls += 1
            if (tokenCalls === 2) {
              await slowTokenGate
            }
            return new Response(
              JSON.stringify({ code: 0, tenant_access_token: `tok_${tokenCalls}`, expire: 7200 })
            )
          }
          getCalls += 1
          return new Response(JSON.stringify({ code: 99991663, msg: 'token expired' }), {
            status: 401
          })
        }
      })
      const pendingRetry = client1.getMessage('om_deadline_retry', {
        maxRateLimitRetries: 0,
        timeoutMs: 80
      })
      const retryRejection = expect(pendingRetry).rejects.toThrow(/aborted/)
      await vi.advanceTimersByTimeAsync(80)
      await retryRejection
      releaseSlowToken()
      await vi.advanceTimersByTimeAsync(0)
      expect(tokenCalls).toBe(2)
      expect(getCalls).toBe(1)

      // 2) Token-expired refresh + retry that fit inside the deadline still succeed.
      let okTokenCalls = 0
      let okGetCalls = 0
      const client2 = new LarkRestClient({
        appId: APP_SCOUT,
        appSecret: 'sec',
        region: 'feishu',
        fetchImpl: async (input) => {
          const url = String(input)
          if (url.endsWith('/open-apis/auth/v3/tenant_access_token/internal')) {
            okTokenCalls += 1
            return new Response(
              JSON.stringify({
                code: 0,
                tenant_access_token: `tok_ok_${okTokenCalls}`,
                expire: 7200
              })
            )
          }
          okGetCalls += 1
          if (okGetCalls === 1) {
            return new Response(JSON.stringify({ code: 99991663, msg: 'token expired' }), {
              status: 401
            })
          }
          return new Response(
            JSON.stringify({
              code: 0,
              data: {
                items: [
                  {
                    message_id: 'om_retry_child',
                    upper_message_id: 'om_ok_retry',
                    msg_type: 'text',
                    body: { content: JSON.stringify({ text: 'retried ok' }) }
                  }
                ]
              }
            })
          )
        }
      })
      const retried = await client2.getMessage('om_ok_retry', {
        maxRateLimitRetries: 0,
        timeoutMs: 1_000
      })
      expect(retried).toHaveLength(1)
      expect(okTokenCalls).toBe(2)
      expect(okGetCalls).toBe(2)

      // 3) History expansion returns incomplete when token refresh outlasts budget and never starts a late GET.
      let histGetCalls = 0
      let releaseHistToken!: () => void
      const histTokenGate = new Promise<void>((resolve) => {
        releaseHistToken = resolve
      })
      const client3 = new LarkRestClient({
        appId: APP_SCOUT,
        appSecret: 'sec',
        region: 'feishu',
        fetchImpl: async (input) => {
          const url = String(input)
          if (url.endsWith('/open-apis/auth/v3/tenant_access_token/internal')) {
            await histTokenGate
            return new Response(
              JSON.stringify({ code: 0, tenant_access_token: 'tok_late', expire: 7200 })
            )
          }
          histGetCalls += 1
          return new Response(JSON.stringify({ code: 0, data: { items: [] } }))
        }
      })
      const entries = [
        {
          msg: { messageId: 'om_hist_late', msgType: 'merge_forward' },
          text: 'Merged and Forwarded Message'
        }
      ]
      const pendingHist = expandLarkHistoryMergeForwards({
        entries,
        client: client3,
        app,
        bot,
        stateStore,
        names: new Map(),
        maxTotalChars: 2000,
        deadlineAt: 1_700_000_000_200,
        maxCount: 3
      })
      await vi.advanceTimersByTimeAsync(150)
      const histRes = await pendingHist
      expect(histRes.incomplete).toBe(true)
      expect(entries[0]!.text).toBe('Merged and Forwarded Message')
      releaseHistToken()
      await vi.advanceTimersByTimeAsync(0)
      expect(histGetCalls).toBe(0)
    } finally {
      vi.useRealTimers()
      stateStore.close()
    }
  })
})
