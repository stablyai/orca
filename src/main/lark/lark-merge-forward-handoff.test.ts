// Regression tests for merge_forward retry reservation, disconnect status-card cleanup,
// watermark disconnect fencing, and pre/post-budget attachment staging cleanup.
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ConnectorAsker } from '../../shared/connectors/connector-cloud-contract'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { makeTestBot } from '../bots/bot.test-fixture'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { AgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store'
import { setAgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { LarkBridge } from './lark-bridge'
import { prepareLarkMergeForwardMessage } from './lark-merge-forward'
import {
  MAX_MERGE_FORWARD_MESSAGE_CHARS,
  MAX_MERGE_FORWARD_TOTAL_CHARS
} from './lark-merge-forward-format'
import {
  expandLarkHistoryMergeForwards,
  MAX_HISTORY_MERGE_FORWARD_RETRIES
} from './lark-merge-forward-history'
import { LarkRestClient } from './lark-rest-client'
import type { LarkRouter, LarkRoutedMessage } from './lark-router'
import { LarkStateStore } from './lark-state-store'
import { clearLarkTopicState } from './lark-topic-turn'

const APP_SCOUT = 'cli_f4a9b2c1d8e70003'
const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...Array(32).fill(9)])
const PDF = Buffer.from('%PDF-1.7 test doc')

function makeAppCredential(botId: string) {
  return {
    appId: APP_SCOUT,
    botId,
    appSecret: 'sec',
    region: 'feishu' as const,
    botOpenId: 'ou_bot_scout',
    ownerOpenId: 'ou_owner_lin',
    ownerName: 'Lin',
    installationId: 'inst_handoff_1',
    updatedAt: '2026-12-18T00:00:00.000Z'
  }
}

function makeRouted(
  bot: ReturnType<typeof makeTestBot>,
  overrides: Partial<Omit<LarkRoutedMessage, 'event'>> & {
    event?: Partial<LarkRoutedMessage['event']>
  } = {}
): LarkRoutedMessage {
  const { event: eventOverrides, ...rest } = overrides
  return {
    app: makeAppCredential(bot.id),
    bot,
    role: 'owner',
    senderName: 'Lin',
    isGroup: true,
    mentionedBot: true,
    text: 'please review',
    teammateContext: [],
    ...rest,
    event: {
      appId: APP_SCOUT,
      messageId: 'om_msg_1',
      chatId: 'oc_group_1',
      chatType: 'group',
      msgType: 'text',
      content: JSON.stringify({ text: 'please review' }),
      senderOpenId: 'ou_owner_lin',
      senderType: 'user',
      createTime: '1700000010000',
      mentions: [{ key: '@_user_1', openId: 'ou_bot_scout', name: 'Scout' }],
      ...eventOverrides
    }
  }
}

describe('Lark merge_forward handoff, retry reservation, and cleanup invariants', () => {
  let storeDir = ''
  let previousSecretStore: PropertyDescriptor | undefined

  beforeEach(() => {
    clearLarkTopicState()
    storeDir = mkdtempSync(join(tmpdir(), 'lark-mf-handoff-'))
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
    const store = new AgentSessionAttachmentStore(storeDir, { hasSession: () => true })
    setAgentSessionAttachmentStore(store)
  })

  afterEach(() => {
    clearLarkTopicState()
    setAgentSessionAttachmentStore(null)
    vi.restoreAllMocks()
    Object.defineProperty(
      globalThis,
      SECRET_STORE_SLOT,
      previousSecretStore ?? { value: undefined, writable: true, configurable: true }
    )
    rmSync(storeDir, { recursive: true, force: true })
  })

  it('reserves retry slots across 3 newer forwards and explicitly retires a persistently failing forward', async () => {
    const bot = makeTestBot({ id: 'bot-scout', name: 'Scout' })
    const stateStore = new LarkStateStore(':memory:')
    stateStore.upsertThread({
      appId: APP_SCOUT,
      threadId: 'omt_retry_1',
      rootMessageId: 'om_root_1',
      chatId: 'oc_group_1',
      botId: bot.id,
      now: 1_700_000_000_000
    })

    let failF1 = true
    const threadItems: Record<string, unknown>[] = [
      {
        message_id: 'om_f1',
        msg_type: 'merge_forward',
        create_time: '1700000001000',
        sender: { id: 'ou_owner_lin', sender_type: 'user' },
        body: { content: 'Merged and Forwarded Message' }
      }
    ]
    const getCalls: string[] = []
    const client = new LarkRestClient({
      appId: APP_SCOUT,
      appSecret: 'sec',
      region: 'feishu',
      fetchImpl: async (input) => {
        const url = String(input)
        if (url.endsWith('/open-apis/auth/v3/tenant_access_token/internal')) {
          return new Response(JSON.stringify({ code: 0, tenant_access_token: 'tok', expire: 7200 }))
        }
        if (url.includes('/reactions')) {
          return new Response(JSON.stringify({ code: 0, data: { reaction_id: 'rx_1' } }))
        }
        if (url.includes('/reply')) {
          return new Response(
            JSON.stringify({ code: 0, data: { message_id: 'om_card_1', thread_id: 'omt_retry_1' } })
          )
        }
        if (url.includes('/open-apis/im/v1/messages?')) {
          return new Response(
            JSON.stringify({
              code: 0,
              data: { items: threadItems.toReversed(), has_more: false }
            })
          )
        }
        const m = /\/open-apis\/im\/v1\/messages\/([^/?]+)/.exec(url)
        if (m) {
          const id = decodeURIComponent(m[1]!)
          getCalls.push(id)
          if (id === 'om_f1' && failF1) {
            return new Response(JSON.stringify({ code: 99991400, msg: 'temporary overload' }), {
              status: 503
            })
          }
          return new Response(
            JSON.stringify({
              code: 0,
              data: {
                items: [
                  { message_id: id, msg_type: 'merge_forward', body: { content: 'Merged' } },
                  {
                    message_id: `${id}_child`,
                    upper_message_id: id,
                    msg_type: 'text',
                    create_time: '1700000000500',
                    sender: { id: 'ou_owner_lin', sender_type: 'user' },
                    body: { content: JSON.stringify({ text: `expanded:${id}` }) }
                  }
                ]
              }
            })
          )
        }
        return new Response(JSON.stringify({ code: 0, data: {} }))
      }
    })

    const contexts: (ConnectorAsker['context'] | undefined)[] = []
    let linked = false
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test seam captures accepted topic context.
    const seam = {
      watch: () => () => {},
      linkedChat: () =>
        linked ? { sessionId: 'sess_retry', bot: { kind: 'bot', botId: bot.id } } : null,
      start: async (_h: unknown, key: unknown, _id: string, input: { asker?: ConnectorAsker }) => {
        linked = true
        contexts.push(input.asker?.context)
        return { conversation: key, initial: { outcome: 'accepted' as const } }
      },
      send: async (_h: unknown, _key: unknown, _id: string, msg: { asker?: ConnectorAsker }) => {
        contexts.push(msg.asker?.context)
        return { outcome: 'accepted' as const }
      }
    } as unknown as ExternalConversationSeam

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal router stub for bridge unit test.
    const router = {} as LarkRouter
    const bridge = new LarkBridge({
      seam: () => seam,
      host: () => ({}),
      stateStore,
      getClient: () => client,
      listConnectedAppIds: () => [APP_SCOUT],
      getBotNameForApp: () => 'Scout',
      getRouter: () => router
    })

    // Turn 1: F1 fails transiently -> watermark must stay held.
    await bridge.dispatchInbound(
      makeRouted(bot, {
        existingThreadId: 'omt_retry_1',
        existingRootMessageId: 'om_root_1',
        event: { messageId: 'om_ask_1', threadId: 'omt_retry_1', createTime: '1700000002000' }
      })
    )
    expect(
      stateStore.findThread(APP_SCOUT, { threadId: 'omt_retry_1' })?.lastHandledCreateTime
    ).toBeUndefined()

    // 3 newer forwards arrive (F2, F3, F4) and F1 recovers.
    failF1 = false
    threadItems.push(
      {
        message_id: 'om_f2',
        msg_type: 'merge_forward',
        create_time: '1700000003000',
        sender: { id: 'ou_owner_lin', sender_type: 'user' },
        body: { content: 'Merged and Forwarded Message' }
      },
      {
        message_id: 'om_f3',
        msg_type: 'merge_forward',
        create_time: '1700000004000',
        sender: { id: 'ou_owner_lin', sender_type: 'user' },
        body: { content: 'Merged and Forwarded Message' }
      },
      {
        message_id: 'om_f4',
        msg_type: 'merge_forward',
        create_time: '1700000005000',
        sender: { id: 'ou_owner_lin', sender_type: 'user' },
        body: { content: 'Merged and Forwarded Message' }
      }
    )

    // Turn 2: F1 MUST be reserved and retried despite 3 newer forwards (F2, F3, F4).
    getCalls.length = 0
    await bridge.dispatchInbound(
      makeRouted(bot, {
        existingThreadId: 'omt_retry_1',
        existingRootMessageId: 'om_root_1',
        event: { messageId: 'om_ask_2', threadId: 'omt_retry_1', createTime: '1700000006000' }
      })
    )
    expect(getCalls).toContain('om_f1')
    expect(getCalls).toHaveLength(3)
    const turn2Texts = (contexts.at(-1) ?? []).flatMap((i) => ('text' in i ? [i.text] : []))
    expect(turn2Texts.some((t) => t.includes('expanded:om_f1'))).toBe(true)
    // Because F2 was displaced from newest-3 by F1's reserved retry, watermark stays held for Turn 3.
    expect(
      stateStore.findThread(APP_SCOUT, { threadId: 'omt_retry_1' })?.lastHandledCreateTime
    ).toBeUndefined()

    // Turn 3: F2 is now expanded and watermark advances cleanly.
    getCalls.length = 0
    await bridge.dispatchInbound(
      makeRouted(bot, {
        existingThreadId: 'omt_retry_1',
        existingRootMessageId: 'om_root_1',
        event: { messageId: 'om_ask_3', threadId: 'omt_retry_1', createTime: '1700000007000' }
      })
    )
    expect(getCalls).toContain('om_f2')
    expect(
      stateStore.findThread(APP_SCOUT, { threadId: 'omt_retry_1' })?.lastHandledCreateTime
    ).toBe('1700000007000')

    // Now test explicit retirement after MAX_HISTORY_MERGE_FORWARD_RETRIES consecutive transient failures.
    stateStore.upsertThread({
      appId: APP_SCOUT,
      threadId: 'omt_retire_1',
      rootMessageId: 'om_root_retire',
      chatId: 'oc_group_1',
      botId: bot.id,
      now: 1_700_000_000_000
    })
    failF1 = true
    threadItems.length = 0
    threadItems.push({
      message_id: 'om_f1',
      msg_type: 'merge_forward',
      create_time: '1700000008000',
      sender: { id: 'ou_owner_lin', sender_type: 'user' },
      body: { content: 'Merged and Forwarded Message' }
    })
    for (let attempt = 1; attempt <= MAX_HISTORY_MERGE_FORWARD_RETRIES; attempt += 1) {
      await bridge.dispatchInbound(
        makeRouted(bot, {
          existingThreadId: 'omt_retire_1',
          existingRootMessageId: 'om_root_retire',
          event: {
            messageId: `om_retire_ask_${attempt}`,
            threadId: 'omt_retire_1',
            createTime: String(1700000009000 + attempt * 1000)
          }
        })
      )
      const wm = stateStore.findThread(APP_SCOUT, {
        threadId: 'omt_retire_1'
      })?.lastHandledCreateTime
      if (attempt < MAX_HISTORY_MERGE_FORWARD_RETRIES) {
        expect(wm).toBeUndefined()
      } else {
        expect(wm).toBe(String(1700000009000 + attempt * 1000))
      }
    }
    bridge.stopWatching()
    stateStore.close()
  })

  it('cleans up or persists a group status card created during openOrReuseLarkContainer when app disconnects', async () => {
    const bot = makeTestBot({ id: 'bot-scout', name: 'Scout' })
    for (const deleteStatus of [200, 503] as const) {
      const stateStore = new LarkStateStore(':memory:')
      let connected = true
      let releaseReply!: () => void
      let replyEntered!: () => void
      const replyStarted = new Promise<void>((resolve) => {
        replyEntered = resolve
      })
      const replyGate = new Promise<void>((resolve) => {
        releaseReply = resolve
      })
      const deletedIds: string[] = []
      const deliveries: unknown[] = []

      const client = new LarkRestClient({
        appId: APP_SCOUT,
        appSecret: 'sec',
        region: 'feishu',
        fetchImpl: async (input, init) => {
          const url = String(input)
          if (url.endsWith('/open-apis/auth/v3/tenant_access_token/internal')) {
            return new Response(
              JSON.stringify({ code: 0, tenant_access_token: 'tok', expire: 7200 })
            )
          }
          if (url.includes('/reactions')) {
            return new Response(JSON.stringify({ code: 0, data: { reaction_id: 'rx_1' } }))
          }
          if (url.includes('/reply')) {
            replyEntered()
            await replyGate
            return new Response(
              JSON.stringify({
                code: 0,
                data: {
                  message_id: `om_card_${deleteStatus}`,
                  thread_id: `omt_grp_${deleteStatus}`
                }
              })
            )
          }
          if (init?.method === 'PATCH') {
            return new Response(JSON.stringify({ code: 0, data: {} }))
          }
          if (init?.method === 'DELETE') {
            const m = /\/open-apis\/im\/v1\/messages\/([^/?]+)/.exec(url)
            if (m) {
              deletedIds.push(decodeURIComponent(m[1]!))
            }
            return new Response(JSON.stringify({ code: deleteStatus === 200 ? 0 : 50000 }), {
              status: deleteStatus
            })
          }
          return new Response(JSON.stringify({ code: 0, data: {} }))
        }
      })

      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test seam verifies no delivery occurs after disconnect.
      const seam = {
        watch: () => () => {},
        linkedChat: () => null,
        start: async (_h: unknown, key: unknown) => {
          deliveries.push(key)
          return { conversation: key, initial: { outcome: 'accepted' as const } }
        },
        send: async () => {
          deliveries.push('send')
          return { outcome: 'accepted' as const }
        }
      } as unknown as ExternalConversationSeam

      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal router stub.
      const router = {} as LarkRouter
      const bridge = new LarkBridge({
        seam: () => seam,
        host: () => ({}),
        stateStore,
        getClient: () => (connected ? client : null),
        listConnectedAppIds: () => (connected ? [APP_SCOUT] : []),
        getBotNameForApp: () => 'Scout',
        getRouter: () => router
      })

      const pending = bridge.dispatchInbound(
        makeRouted(bot, {
          event: { messageId: `om_open_${deleteStatus}`, createTime: '1700000010000' }
        })
      )
      await replyStarted
      connected = false
      bridge.clearApp(APP_SCOUT)
      releaseReply()
      await pending

      expect(deliveries).toEqual([])
      expect(deletedIds).toEqual([`om_card_${deleteStatus}`])
      const persisted = stateStore.listPendingStatusCards(APP_SCOUT)
      if (deleteStatus === 200) {
        expect(persisted).toEqual([])
      } else {
        expect(persisted.map((c) => c.messageId)).toEqual([`om_card_${deleteStatus}`])
      }
      bridge.stopWatching()
      stateStore.close()
    }
  })

  it('does not advance the Lark watermark when disconnect races right after seam acceptance', async () => {
    const bot = makeTestBot({ id: 'bot-scout', name: 'Scout' })
    const stateStore = new LarkStateStore(':memory:')
    stateStore.upsertThread({
      appId: APP_SCOUT,
      threadId: 'omt_wm_race',
      rootMessageId: 'om_root_wm',
      chatId: 'oc_group_1',
      botId: bot.id,
      now: 1_700_000_000_000
    })
    let connected = true
    const client = new LarkRestClient({
      appId: APP_SCOUT,
      appSecret: 'sec',
      region: 'feishu',
      fetchImpl: async (input) => {
        const url = String(input)
        if (url.endsWith('/open-apis/auth/v3/tenant_access_token/internal')) {
          return new Response(JSON.stringify({ code: 0, tenant_access_token: 'tok', expire: 7200 }))
        }
        if (url.includes('/open-apis/im/v1/messages?')) {
          return new Response(JSON.stringify({ code: 0, data: { items: [], has_more: false } }))
        }
        return new Response(
          JSON.stringify({ code: 0, data: { reaction_id: 'rx_1', message_id: 'om_c1' } })
        )
      }
    })
    let bridge!: LarkBridge
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test seam disconnects after accepting the turn.
    const seam = {
      watch: () => () => {},
      linkedChat: () => null,
      start: async (_h: unknown, key: unknown) => {
        // Turn was accepted, then app disconnects before returning to LarkBridge.
        connected = false
        bridge.clearApp(APP_SCOUT)
        return { conversation: key, initial: { outcome: 'accepted' as const } }
      },
      send: async () => ({ outcome: 'accepted' as const })
    } as unknown as ExternalConversationSeam

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal router stub.
    const router = {} as LarkRouter
    bridge = new LarkBridge({
      seam: () => seam,
      host: () => ({}),
      stateStore,
      getClient: () => (connected ? client : null),
      listConnectedAppIds: () => (connected ? [APP_SCOUT] : []),
      getBotNameForApp: () => 'Scout',
      getRouter: () => router
    })

    await bridge.dispatchInbound(
      makeRouted(bot, {
        existingThreadId: 'omt_wm_race',
        existingRootMessageId: 'om_root_wm',
        event: { messageId: 'om_wm_ask', threadId: 'omt_wm_race', createTime: '1700000020000' }
      })
    )
    expect(
      stateStore.findThread(APP_SCOUT, { threadId: 'omt_wm_race' })?.lastHandledCreateTime
    ).toBeUndefined()
    bridge.stopWatching()
    stateStore.close()
  })

  it('prunes over-budget child attachments before download and releases omitted or unhanded staged files', async () => {
    const bot = makeTestBot({ id: 'bot-scout', name: 'Scout' })
    const app = makeAppCredential(bot.id)
    const stateStore = new LarkStateStore(':memory:')
    const resourceRequests: string[] = []

    const fillCount = Math.floor(MAX_MERGE_FORWARD_TOTAL_CHARS / MAX_MERGE_FORWARD_MESSAGE_CHARS)
    const fillerChildren = Array.from({ length: fillCount - 1 }, (_, i) => ({
      message_id: `om_fill_${i}`,
      upper_message_id: 'om_fwd_budget',
      msg_type: 'text',
      create_time: String(1700000001000 + i),
      sender: { id: 'ou_owner_lin', sender_type: 'user' },
      body: { content: JSON.stringify({ text: 'a'.repeat(MAX_MERGE_FORWARD_MESSAGE_CHARS) }) }
    }))
    // Child at index fillCount-1 has 1990 chars + image: passes text pre-check, overflows after attachment line!
    const boundaryChild = {
      message_id: 'om_boundary_img',
      upper_message_id: 'om_fwd_budget',
      msg_type: 'post',
      create_time: String(1700000005000),
      sender: { id: 'ou_owner_lin', sender_type: 'user' },
      body: {
        content: JSON.stringify({
          content: [
            [{ tag: 'text', text: 'b'.repeat(MAX_MERGE_FORWARD_MESSAGE_CHARS - 10) }],
            [{ tag: 'img', image_key: 'img_boundary' }]
          ]
        })
      }
    }
    // Child after that is already past 20,000 chars: must NEVER be downloaded!
    const overBudgetChild = {
      message_id: 'om_over_budget_file',
      upper_message_id: 'om_fwd_budget',
      msg_type: 'file',
      create_time: String(1700000006000),
      sender: { id: 'ou_owner_lin', sender_type: 'user' },
      body: { content: JSON.stringify({ file_key: 'file_never_fetch', file_name: 'skip.pdf' }) }
    }

    const client = new LarkRestClient({
      appId: APP_SCOUT,
      appSecret: 'sec',
      region: 'feishu',
      fetchImpl: async (input) => {
        const url = String(input)
        if (url.endsWith('/open-apis/auth/v3/tenant_access_token/internal')) {
          return new Response(JSON.stringify({ code: 0, tenant_access_token: 'tok', expire: 7200 }))
        }
        if (url.includes('/resources/')) {
          resourceRequests.push(url)
          return new Response(url.includes('img_') ? PNG : PDF, {
            status: 200,
            headers: { 'Content-Type': 'application/octet-stream' }
          })
        }
        if (url.includes('/open-apis/im/v1/messages/om_fwd_budget')) {
          return new Response(
            JSON.stringify({
              code: 0,
              data: {
                items: [
                  { message_id: 'om_fwd_budget', msg_type: 'merge_forward', body: { content: '' } },
                  ...fillerChildren,
                  boundaryChild,
                  overBudgetChild
                ]
              }
            })
          )
        }
        if (url.includes('/open-apis/im/v1/messages/om_fwd_refused')) {
          return new Response(
            JSON.stringify({
              code: 0,
              data: {
                items: [
                  {
                    message_id: 'om_fwd_refused',
                    msg_type: 'merge_forward',
                    body: { content: '' }
                  },
                  {
                    message_id: 'om_refused_child',
                    upper_message_id: 'om_fwd_refused',
                    msg_type: 'image',
                    create_time: '1700000001000',
                    sender: { id: 'ou_owner_lin', sender_type: 'user' },
                    body: { content: JSON.stringify({ image_key: 'img_refused_turn' }) }
                  }
                ]
              }
            })
          )
        }
        return new Response(
          JSON.stringify({ code: 0, data: { reaction_id: 'rx_1', message_id: 'om_c1' } })
        )
      }
    })

    const prepared = await prepareLarkMergeForwardMessage({
      client,
      event: {
        appId: APP_SCOUT,
        messageId: 'om_fwd_budget',
        chatId: 'oc_dm_1',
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
    expect(prepared).not.toBeNull()
    expect(prepared!.images).toEqual([])
    expect(resourceRequests.some((u) => u.includes('file_never_fetch'))).toBe(false)
    expect(resourceRequests.some((u) => u.includes('img_boundary'))).toBe(true)
    // Boundary child was omitted after staging -> its file must be cleaned up immediately!
    expect(readdirSync(storeDir)).toEqual([])

    // Also verify LarkBridge releases staged files when a prepared forward is refused by seam.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test seam refuses delivery.
    const refusingSeam = {
      watch: () => () => {},
      linkedChat: () => null,
      start: async (_h: unknown, key: unknown) => ({
        conversation: key,
        initial: { outcome: 'refused' as const, reason: 'bot_paused' as const }
      }),
      send: async () => ({ outcome: 'refused' as const, reason: 'bot_paused' as const })
    } as unknown as ExternalConversationSeam
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal router stub.
    const router = {} as LarkRouter
    const bridge = new LarkBridge({
      seam: () => refusingSeam,
      host: () => ({}),
      stateStore,
      getClient: () => client,
      listConnectedAppIds: () => [APP_SCOUT],
      getBotNameForApp: () => 'Scout',
      getRouter: () => router
    })
    await bridge.dispatchInbound(
      makeRouted(bot, {
        isGroup: false,
        mentionedBot: false,
        event: {
          messageId: 'om_fwd_refused',
          chatId: 'oc_dm_1',
          chatType: 'p2p',
          msgType: 'merge_forward',
          content: 'Merged and Forwarded Message',
          mentions: []
        }
      })
    )
    expect(resourceRequests.some((u) => u.includes('img_refused_turn'))).toBe(true)
    expect(readdirSync(storeDir)).toEqual([])
    bridge.stopWatching()
    stateStore.close()
  })

  it('does not count skipped remainingMs <= 0 lookups toward maxRetries or prematurely retire the forward', async () => {
    const bot = makeTestBot({ id: 'bot-scout', name: 'Scout' })
    const app = makeAppCredential(bot.id)
    const stateStore = new LarkStateStore(':memory:')
    let getMessageCalls = 0
    const client = new LarkRestClient({
      appId: APP_SCOUT,
      appSecret: 'sec',
      region: 'feishu',
      fetchImpl: async (input) => {
        const url = String(input)
        if (url.endsWith('/open-apis/auth/v3/tenant_access_token/internal')) {
          return new Response(JSON.stringify({ code: 0, tenant_access_token: 'tok', expire: 7200 }))
        }
        getMessageCalls += 1
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              items: [
                {
                  message_id: 'om_f_budget',
                  msg_type: 'merge_forward',
                  body: { content: 'Merged' }
                },
                {
                  message_id: 'om_f_budget_child',
                  upper_message_id: 'om_f_budget',
                  msg_type: 'text',
                  create_time: '1700000000500',
                  sender: { id: 'ou_owner_lin', sender_type: 'user' },
                  body: { content: JSON.stringify({ text: 'recovered after tight budget' }) }
                }
              ]
            }
          })
        )
      }
    })
    const threadKey = `${APP_SCOUT}:omt_tight_budget`
    try {
      // Exceed MAX_HISTORY_MERGE_FORWARD_RETRIES consecutive turns where remainingMs <= 0 (skipped).
      for (let i = 0; i < MAX_HISTORY_MERGE_FORWARD_RETRIES + 2; i += 1) {
        const entries = [
          {
            msg: { messageId: 'om_f_budget', msgType: 'merge_forward' },
            text: 'Merged and Forwarded Message'
          }
        ]
        const res = await expandLarkHistoryMergeForwards({
          entries,
          client,
          app,
          bot,
          stateStore,
          names: new Map(),
          maxTotalChars: 2000,
          deadlineAt: Date.now() + 10,
          maxCount: 3,
          threadKey
        })
        expect(res.incomplete).toBe(true)
        expect(res.retryState?.pending.get('om_f_budget')).toBe(0)
        expect(res.retryState?.retired.size).toBe(0)
        res.commitRetryState?.()
      }
      expect(getMessageCalls).toBe(0)

      // Once enough budget remains, the forward is still pending (not retired) and expands cleanly.
      const finalEntries = [
        {
          msg: { messageId: 'om_f_budget', msgType: 'merge_forward' },
          text: 'Merged and Forwarded Message'
        }
      ]
      const recovered = await expandLarkHistoryMergeForwards({
        entries: finalEntries,
        client,
        app,
        bot,
        stateStore,
        names: new Map(),
        maxTotalChars: 2000,
        deadlineAt: Date.now() + 5_000,
        maxCount: 3,
        threadKey
      })
      expect(getMessageCalls).toBe(1)
      expect(recovered.incomplete).toBe(false)
      expect(finalEntries[0]!.text).toContain('recovered after tight budget')
    } finally {
      stateStore.close()
    }
  })
})
