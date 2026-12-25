// Real LarkHostService + FakeLarkServer routing tests for main-timeline quotes of tracked threads.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ConnectorAsker } from '../../shared/connectors/connector-cloud-contract'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { makeTestBot } from '../bots/bot.test-fixture'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { FakeLarkServer, type FakeLarkAppConfig } from './__tests__/fake-lark-server'
import { makeFakeJournal } from './__tests__/fake-reply-journal'
import { LarkHostService } from './lark-host-service'
import { larkConversationExternalId, larkReplyAccount } from './lark-message-text'

const APP_ID = 'cli_c1d2e3f4a5b60017'
const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')

type RecordedDelivery = {
  externalId: string
  text: string
  asker?: ConnectorAsker
}

describe('Lark main-timeline quotes of tracked thread roots (real LarkHostService + FakeLarkServer)', () => {
  let dir = ''
  let server: FakeLarkServer | null = null
  let service: LarkHostService | null = null
  let previousSecretStore: PropertyDescriptor | undefined

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'lark-quote-route-'))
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

  async function boot(appOverrides: Partial<FakeLarkAppConfig> = {}) {
    server = new FakeLarkServer()
    const appConfig: FakeLarkAppConfig = {
      appId: APP_ID,
      appSecret: 'sec_quote_route_1',
      botOpenId: 'ou_assistant_sage',
      botName: 'Sage',
      ...appOverrides
    }
    server.registerApp(appConfig)
    await server.start()

    const bot = makeTestBot({
      id: 'assistant-sage',
      name: 'Sage',
      members: [
        {
          id: 'oc_allowed_grp',
          name: 'Allowed Group',
          kind: 'group',
          source: 'lark',
          workspaceId: APP_ID
        }
      ]
    })
    const linked = new Set<string>()
    const deliveries: RecordedDelivery[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test seam captures start/send deliveries.
    const seam = {
      watch: () => () => {},
      linkedChat: (key: { externalId: string }) =>
        linked.has(key.externalId) ? { sessionId: `sess_${key.externalId}` } : null,
      start: async (
        _host: unknown,
        key: { externalId: string },
        _deliveryId: string,
        input: { prompt: string; asker?: ConnectorAsker },
        prepare?: () => Promise<ConnectorAsker>
      ) => {
        const asker = await prepare?.()
        linked.add(key.externalId)
        deliveries.push({ externalId: key.externalId, text: input.prompt, asker })
        return { conversation: key, initial: { outcome: 'accepted' as const } }
      },
      send: async (
        _host: unknown,
        key: { externalId: string },
        _deliveryId: string,
        msg: { text: string; asker?: ConnectorAsker },
        prepare?: () => Promise<ConnectorAsker>
      ) => {
        const asker = await prepare?.()
        deliveries.push({ externalId: key.externalId, text: msg.text, asker })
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
      appSecret: 'sec_quote_route_1',
      region: 'feishu',
      botOpenId: 'ou_assistant_sage',
      botName: 'Sage',
      ownerOpenId: 'ou_owner_mira',
      ownerName: 'Mira'
    })
    await service.start()
    await server.waitForClient(APP_ID)
    return { server, service, appConfig, deliveries, outbox }
  }

  it('keeps a quoted turn anchored when the owner switches new mentions to threads', async () => {
    const { server, service, deliveries, outbox } = await boot({
      chats: [
        { chatId: 'oc_allowed_grp', mode: 'group', members: [] },
        { chatId: 'oc_topic', mode: 'topic', members: [] }
      ]
    })
    const push = async (
      id: string,
      chatId: string,
      command?: string,
      sender = 'ou_owner_mira',
      extra = {}
    ) => {
      await server.pushEvent(APP_ID, 'im.message.receive_v1', {
        sender: { sender_id: { open_id: sender }, sender_type: 'user' },
        message: {
          message_id: id,
          chat_id: chatId,
          chat_type: 'group',
          message_type: 'text',
          content: JSON.stringify({
            text: command ? `@_user_1 /replymode ${command}` : '@_user_1 check build'
          }),
          mentions: [{ key: '@_user_1', id: { open_id: 'ou_assistant_sage' }, name: 'Sage' }],
          ...extra
        }
      })
      await vi.waitFor(() => expect(server.ops.some((op) => op.targetId === id)).toBe(true))
      return server.ops.find((op) => op.targetId === id)?.replyInThread
    }
    await push('om_denied', 'oc_allowed_grp', 'thread', 'ou_member_sam')
    expect(await push('om_ask', 'oc_allowed_grp')).toBe(false)
    const externalId = larkConversationExternalId(APP_ID, 'om_ask')
    await vi.waitFor(() => expect(deliveries.map((s) => s.externalId)).toEqual([externalId]))
    await push('om_change', 'oc_allowed_grp', 'thread')
    expect(await push('om_new', 'oc_allowed_grp')).toBe(true)
    outbox.rows.push({
      account: larkReplyAccount(APP_ID),
      deliveryId: 'om_ask',
      conversation: { source: 'lark', externalId },
      sessionId: 'sess_quote',
      epoch: 'ep_1',
      messageId: 'm_quote',
      queued: false,
      fill: {
        outcome: 'answered',
        answerDeliveryId: 'om_ask',
        prose: 'x'.repeat(40000),
        filledAt: 1700000003000
      }
    })
    service.repliesFilled()
    await vi.waitFor(() => expect(outbox.rows).toHaveLength(0))
    const replies = server.ops.filter((op) => op.kind === 'reply' && op.targetId === 'om_ask')
    expect(replies.some((op) => op.msgType === 'file')).toBe(true)
    expect(replies.some((op) => op.content?.includes('reply.md'))).toBe(true)
    expect(replies.every((op) => op.replyInThread === false)).toBe(true)
    await push('om_reset', 'oc_allowed_grp', 'quote')
    expect(await push('om_again', 'oc_allowed_grp')).toBe(false)
    expect(await push('om_topic', 'oc_topic')).toBe(true)
    expect(
      await push('om_in_thread', 'oc_allowed_grp', undefined, undefined, {
        thread_id: 'omt_native',
        root_id: 'om_ask'
      })
    ).toBe(true)
  })

  it('ignores unmentioned quotes of a tracked thread root, opens a new thread with quoted context on mention, and keeps in-thread and fallback follow-ups working', async () => {
    const {
      server: srv,
      service: svc,
      appConfig,
      deliveries,
      outbox
    } = await boot({
      messagesById: {
        om_tracked_root: [
          {
            message_id: 'om_tracked_root',
            chat_id: 'oc_allowed_grp',
            msg_type: 'text',
            sender: { id: 'ou_owner_mira', sender_type: 'user' },
            body: { content: JSON.stringify({ text: 'Check release checklist' }) }
          }
        ]
      },
      threadMessages: {
        omt_late: [
          {
            message_id: 'om_fb_direct',
            msg_type: 'text',
            create_time: '1700000001000',
            sender: { id: 'ou_owner_mira', sender_type: 'user' },
            body: { content: JSON.stringify({ text: 'start direct fallback' }) }
          },
          {
            message_id: 'om_fb_late_note',
            msg_type: 'text',
            create_time: '1700000002000',
            sender: { id: 'ou_owner_mira', sender_type: 'user' },
            body: { content: JSON.stringify({ text: 'late thread note' }) }
          }
        ]
      }
    })
    const pushMsg = (
      messageId: string,
      text: string,
      extra: Record<string, unknown> = {},
      mention = true
    ) =>
      srv.pushEvent(APP_ID, 'im.message.receive_v1', {
        sender: { sender_id: { open_id: 'ou_owner_mira' }, sender_type: 'user' },
        message: {
          message_id: messageId,
          chat_id: 'oc_allowed_grp',
          chat_type: 'group',
          message_type: 'text',
          content: JSON.stringify({ text }),
          ...(mention
            ? {
                mentions: [{ key: '@_user_1', id: { open_id: 'ou_assistant_sage' }, name: 'Sage' }]
              }
            : {}),
          ...extra
        }
      })

    // 1) Initial top-level @mention opens a real Lark thread omt_om_tracked_root.
    await pushMsg('om_tracked_root', '@_user_1 Check release checklist')
    await vi.waitFor(() => expect(deliveries).toHaveLength(1))
    const trackedExtId = larkConversationExternalId(APP_ID, 'omt_om_tracked_root')
    expect(deliveries[0]!.externalId).toBe(trackedExtId)

    // 2) Unmentioned main-timeline quote of om_tracked_root (no thread_id) stays quiet.
    const opsBeforeUnmentioned = srv.ops.length
    await pushMsg(
      'om_quote_unmentioned',
      'FYI team see above',
      { parent_id: 'om_tracked_root', root_id: 'om_tracked_root' },
      false
    )

    // 3) Mentioned main-timeline quote opens a new thread with om_tracked_root as quoted context.
    await pushMsg('om_quote_mentioned', '@_user_1 Also check Windows', {
      parent_id: 'om_tracked_root',
      root_id: 'om_tracked_root'
    })
    await vi.waitFor(() => expect(deliveries).toHaveLength(2))
    const quotedExtId = larkConversationExternalId(APP_ID, 'omt_om_quote_mentioned')
    expect(deliveries[1]!.externalId).toBe(quotedExtId)
    expect(deliveries[1]!.text).toBe('Also check Windows')
    expect(deliveries[1]!.asker?.context).toEqual([
      { kind: 'quoted', name: 'Mira', text: 'Check release checklist' }
    ])
    expect(
      srv.ops
        .slice(opsBeforeUnmentioned)
        .some((op) => op.kind === 'reply' && op.targetId === 'om_tracked_root')
    ).toBe(false)

    outbox.rows.push({
      account: larkReplyAccount(APP_ID),
      deliveryId: 'om_quote_mentioned',
      conversation: { source: 'lark', externalId: quotedExtId },
      sessionId: 'sess_quote_mentioned',
      epoch: 'ep_1',
      messageId: 'm_quote_mentioned',
      queued: false,
      fill: {
        outcome: 'answered',
        answerDeliveryId: 'om_quote_mentioned',
        prose: 'Windows checked.',
        tookMs: 1_000,
        filledAt: 1_700_000_001_000
      }
    })
    svc.repliesFilled()
    await vi.waitFor(() => expect(outbox.rows).toHaveLength(0))
    expect(
      srv.ops.some(
        (op) =>
          op.kind === 'reply' &&
          op.targetId === 'om_quote_mentioned' &&
          op.replyInThread === true &&
          op.content?.includes('Windows checked.')
      )
    ).toBe(true)

    // 4) Unmentioned follow-up inside the real thread (thread_id set) still matches it.
    await pushMsg(
      'om_in_thread_followup',
      'What about Linux?',
      {
        thread_id: 'omt_om_tracked_root',
        parent_id: 'om_tracked_root',
        root_id: 'om_tracked_root'
      },
      false
    )
    await vi.waitFor(() => expect(deliveries).toHaveLength(3))
    expect(deliveries[2]!.externalId).toBe(trackedExtId)
    expect(deliveries[2]!.text).toBe('What about Linux?')

    // 5) Pre-existing saved real thread record ignores main-timeline quotes while matching in-thread replies.
    svc.stateStore.upsertThread({
      appId: APP_ID,
      threadId: 'omt_legacy_saved',
      rootMessageId: 'om_legacy_root',
      chatId: 'oc_allowed_grp',
      botId: 'assistant-sage',
      now: 1_700_000_000_000
    })
    await pushMsg(
      'om_legacy_quote_unmentioned',
      'unrelated quote of legacy root',
      { parent_id: 'om_legacy_root', root_id: 'om_legacy_root' },
      false
    )
    await pushMsg(
      'om_legacy_in_thread',
      'inside legacy thread',
      { thread_id: 'omt_legacy_saved', parent_id: 'om_legacy_root', root_id: 'om_legacy_root' },
      false
    )
    await vi.waitFor(() => expect(deliveries).toHaveLength(4))
    expect(deliveries[3]!.externalId).toBe(larkConversationExternalId(APP_ID, 'omt_legacy_saved'))
    expect(deliveries[3]!.text).toBe('inside legacy thread')

    // 6) Plain-reply fallback records (direct and quoted) still match main-timeline follow-ups by root_id.
    appConfig.replyInThreadUnsupported = true
    await pushMsg('om_fb_direct', '@_user_1 start direct fallback', {
      create_time: '1700000001000'
    })
    await vi.waitFor(() => expect(deliveries).toHaveLength(5))
    await pushMsg(
      'om_fb_direct_followup',
      'direct follow up',
      { parent_id: 'om_fb_direct', root_id: 'om_fb_direct', create_time: '1700000001500' },
      false
    )
    await vi.waitFor(() => expect(deliveries).toHaveLength(6))
    const directFbExtId = larkConversationExternalId(APP_ID, 'om_fb_direct')
    expect(deliveries.slice(4, 6).map((d) => d.externalId)).toEqual([directFbExtId, directFbExtId])

    // 6b) A fallback conversation whose root later gains a real thread_id keeps its conversation and watermarked history.
    await pushMsg(
      'om_fb_late_followup',
      'late thread follow up',
      {
        thread_id: 'omt_late',
        parent_id: 'om_fb_direct',
        root_id: 'om_fb_direct',
        create_time: '1700000003000'
      },
      false
    )
    await vi.waitFor(() => expect(deliveries).toHaveLength(7))
    expect(deliveries[6]!.externalId).toBe(directFbExtId)
    expect(deliveries[6]!.text).toBe('late thread follow up')
    expect(deliveries[6]!.asker?.context).toEqual([
      { kind: 'earlier', userId: 'ou_owner_mira', name: 'Mira', text: 'late thread note' }
    ])

    await pushMsg('om_fb_quoted', '@_user_1 start quoted fallback', {
      parent_id: 'om_fb_orig',
      root_id: 'om_fb_orig'
    })
    await vi.waitFor(() => expect(deliveries).toHaveLength(8))
    await pushMsg(
      'om_fb_quoted_followup',
      'quoted follow up',
      { parent_id: 'om_fb_quoted', root_id: 'om_fb_orig' },
      false
    )
    await vi.waitFor(() => expect(deliveries).toHaveLength(9))
    const quotedFbExtId = larkConversationExternalId(APP_ID, 'om_fb_quoted')
    expect(deliveries.slice(7, 9).map((d) => d.externalId)).toEqual([quotedFbExtId, quotedFbExtId])

    // 7) Fallback sharing root_id with an earlier omt_* thread is not hidden by the native record.
    await pushMsg('om_fb_same_root', '@_user_1 fallback on tracked root', {
      parent_id: 'om_tracked_root',
      root_id: 'om_tracked_root'
    })
    await vi.waitFor(() => expect(deliveries).toHaveLength(10))
    await pushMsg(
      'om_fb_same_root_followup',
      'follow up on shared root',
      { parent_id: 'om_fb_same_root', root_id: 'om_tracked_root' },
      false
    )
    await vi.waitFor(() => expect(deliveries).toHaveLength(11))
    const sharedRootFbExtId = larkConversationExternalId(APP_ID, 'om_fb_same_root')
    expect(deliveries.slice(9, 11).map((d) => d.externalId)).toEqual([
      sharedRootFbExtId,
      sharedRootFbExtId
    ])
  })
})
