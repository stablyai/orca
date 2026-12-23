// Durability and ultra-early follow-up serialization tests for main_chat Lark group replies.
import { mkdtempSync, rmSync } from 'node:fs'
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
import { LarkStateStore } from './lark-state-store'

const APP_ID = 'cli_a1b2c3d4e5f60901'
const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')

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

  it('flushes main_chat answer replyMessageIds to disk before outbox completion and serializes an ultra-early follow-up to the opening mention', async () => {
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
      isEnabled: () => true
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
      extra: Record<string, unknown>,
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

    // 1) An unmentioned follow-up replying directly to the opening mention while it is still in flight
    //    must serialize behind the opening dispatch rather than being silently ignored.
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

    // 2) Outbox answer completion must flush the newly posted answer card ID to disk BEFORE completing,
    //    so a fresh LarkStateStore loaded immediately (simulating abrupt crash) already has the parent binding.
    outbox.rows.push({
      account: larkReplyAccount(APP_ID),
      deliveryId: 'om_open_1',
      conversation: { source: 'lark', externalId: extId },
      sessionId: 'sess_dur',
      epoch: 'ep_1',
      messageId: 'm_1',
      queued: false,
      fill: {
        outcome: 'answered',
        answerDeliveryId: 'om_open_1',
        prose: 'Durable main-chat answer.',
        tookMs: 120,
        filledAt: 1_700_000_002_000
      }
    })
    service.repliesFilled()
    await vi.waitFor(() => expect(outbox.rows).toHaveLength(0))

    const answerOps = server.ops.filter((op) => op.kind === 'reply' && op.targetId === 'om_open_1')
    const answerCardId = answerOps.at(-1)?.messageId
    expect(answerCardId).toBeTruthy()

    const crashRecovered = new LarkStateStore(service.stateStore.path)
    try {
      await crashRecovered.load()
      expect(crashRecovered.findThread(APP_ID, { replyMessageId: answerCardId! })?.threadId).toBe(
        'om_open_1'
      )
    } finally {
      crashRecovered.close()
    }
  })
})
