import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { makeTestBot } from '../bots/bot.test-fixture'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { FakeLarkServer } from './__tests__/fake-lark-server'
import { larkReplyAccount } from './lark-message-text'
import { LarkCredentialStore, type LarkAppCredential } from './lark-credential-store'
import { LarkHostService } from './lark-host-service'
import { listLarkCandidatePeople } from './lark-people-directory'
import { DEFAULT_MAX_CONSECUTIVE_BOT_HOPS, LarkRouter, type LarkRoutedMessage } from './lark-router'
import { LarkStateStore } from './lark-state-store'

const APP_SCOUT = 'cli_a1b2c3d4e5f60001'
const APP_PIP = 'cli_a1b2c3d4e5f60002'
const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')

function makeApp(overrides: Partial<LarkAppCredential> = {}): LarkAppCredential {
  return {
    appId: APP_PIP,
    appSecret: 'sec_pip',
    region: 'feishu',
    botId: 'bot-pip',
    ownerOpenId: 'ou_owner_ada',
    botOpenId: 'ou_bot_pip',
    botName: 'Pip',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides
  }
}

describe('Lark bot-to-bot handoff', () => {
  const stores: LarkStateStore[] = []
  const dirs: string[] = []
  const servers: FakeLarkServer[] = []
  const services: LarkHostService[] = []
  let previousSecretStore: PropertyDescriptor | undefined

  beforeEach(() => {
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
    for (const service of services.splice(0)) {
      service.stop()
    }
    for (const server of servers.splice(0)) {
      await server.close()
    }
    for (const store of stores.splice(0)) {
      store.close()
    }
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function setupRouter(
    options: {
      appOverrides?: Partial<LarkAppCredential>
      paused?: boolean
      members?: { id: string; name: string; source: 'lark'; workspaceId?: string }[]
      maxConsecutiveBotHops?: number
      failNextNotes?: number
    } = {}
  ) {
    const stateStore = new LarkStateStore(':memory:')
    stores.push(stateStore)
    const app = makeApp(options.appOverrides)
    const bot = makeTestBot({
      id: 'bot-pip',
      name: 'Pip',
      paused: options.paused ?? false,
      members: options.members ?? [
        { id: 'ou_bot_scout', name: 'Scout', source: 'lark', workspaceId: APP_PIP }
      ]
    })
    const routed: LarkRoutedMessage[] = []
    const notices: { sender: string; text: string }[] = []
    const notes: { sender: string; text: string }[] = []
    let remainingNoteFailures = options.failNextNotes ?? 0
    const router = new LarkRouter({
      stateStore,
      getApp: (id) => (id === app.appId ? app : null),
      getBot: (id) => (id === bot.id ? bot : null),
      onAuthorizedMessage: async (msg) => void routed.push(msg),
      sendNotice: async (_app, ev, text) => void notices.push({ sender: ev.senderOpenId, text }),
      sendNote: async (_app, ev, text) => {
        if (remainingNoteFailures > 0) {
          remainingNoteFailures -= 1
          return false
        }
        notes.push({ sender: ev.senderOpenId, text })
        return true
      },
      maxConsecutiveBotHops: options.maxConsecutiveBotHops
    })
    return { router, stateStore, routed, notices, notes }
  }

  const botMentionEvent = (
    messageId: string,
    overrides: Partial<Parameters<LarkRouter['handleMessage']>[0]> = {}
  ) => ({
    appId: APP_PIP,
    messageId,
    chatId: 'oc_grp',
    chatType: 'group',
    threadId: 'omt_root',
    rootId: 'om_root',
    msgType: 'text',
    content: JSON.stringify({ text: '@_user_1 verify build' }),
    senderOpenId: 'ou_bot_scout',
    senderType: 'bot',
    mentions: [{ key: '@_user_1', openId: 'ou_bot_pip', name: 'Pip' }],
    ...overrides
  })

  it('enforces bot allowlist, member-only role, group-only scope, explicit @-mention, and silent rejection', async () => {
    // Even if ownerOpenId somehow matched a bot sender, bots never receive owner role.
    const { router, stateStore, routed, notices } = setupRouter({
      appOverrides: { ownerOpenId: 'ou_bot_scout' }
    })

    // 1) Unlisted bot mentioning Pip -> silently ignored (no turn-away notice), recorded as seen.
    await router.handleMessage(botMentionEvent('om_unlisted', { senderOpenId: 'ou_bot_stranger' }))
    expect(routed).toHaveLength(0)
    expect(notices).toHaveLength(0)
    expect(stateStore.listSeenPeople(APP_PIP).some((p) => p.openId === 'ou_bot_stranger')).toBe(
      true
    )

    // 2) Allowlisted bot in P2P DM -> rejected silently.
    await router.handleMessage(botMentionEvent('om_dm', { chatType: 'p2p' }))
    expect(routed).toHaveLength(0)
    expect(notices).toHaveLength(0)

    // 3) Self bot sender -> rejected silently.
    await router.handleMessage(botMentionEvent('om_self', { senderOpenId: 'ou_bot_pip' }))
    expect(routed).toHaveLength(0)

    // 4) Allowlisted bot mentioning Pip in group (both senderType 'bot' and 'app') -> routed as 'member'.
    await router.handleMessage(botMentionEvent('om_ok_bot', { senderType: 'bot' }))
    await router.handleMessage(botMentionEvent('om_ok_app', { senderType: 'app' }))
    expect(routed).toHaveLength(2)
    expect(routed[0]).toMatchObject({ role: 'member', senderName: 'Scout', text: 'verify build' })
    expect(routed[1]).toMatchObject({ role: 'member', senderName: 'Scout', text: 'verify build' })

    // 5) Allowlisted bot replying in an existing thread WITHOUT @-mention does not wake Pip, but buffers context.
    stateStore.upsertThread({
      appId: APP_PIP,
      threadId: 'omt_existing',
      rootMessageId: 'om_existing_root',
      chatId: 'oc_grp',
      botId: 'bot-pip',
      now: 1_700_000_000_000
    })
    await router.handleMessage({
      appId: APP_PIP,
      messageId: 'om_bot_chatter',
      chatId: 'oc_grp',
      chatType: 'group',
      threadId: 'omt_existing',
      rootId: 'om_existing_root',
      msgType: 'text',
      content: JSON.stringify({ text: 'build logs uploaded' }),
      senderOpenId: 'ou_bot_scout',
      senderType: 'bot',
      mentions: []
    })
    expect(routed).toHaveLength(2)
    await router.handleMessage(
      botMentionEvent('om_bot_followup', {
        threadId: 'omt_existing',
        rootId: 'om_existing_root'
      })
    )
    expect(routed).toHaveLength(3)
    expect(routed[2]?.teammateContext).toEqual([
      { userId: 'ou_bot_scout', name: 'Scout', text: 'build logs uploaded' }
    ])

    // 6) Paused bot silently ignores peer bot mentions (no paused notice).
    const paused = setupRouter({ paused: true })
    await paused.router.handleMessage(botMentionEvent('om_paused'))
    expect(paused.routed).toHaveLength(0)
    expect(paused.notices).toHaveLength(0)
  })

  it('caps consecutive bot hops per thread, retries pause note on send failure, and resets when a human speaks', async () => {
    expect(DEFAULT_MAX_CONSECUTIVE_BOT_HOPS).toBe(3)
    const { router, routed, notes } = setupRouter({ failNextNotes: 1 })

    for (let i = 1; i <= 3; i += 1) {
      await router.handleMessage(botMentionEvent(`om_hop_${i}`))
    }
    expect(routed).toHaveLength(3)
    expect(notes).toHaveLength(0)

    // Hop 4 trips the breaker, its note send fails, so hop 5 retries the note; hop 6 stays silent.
    await router.handleMessage(botMentionEvent('om_hop_4'))
    expect(routed).toHaveLength(3)
    expect(notes).toHaveLength(0)
    await router.handleMessage(botMentionEvent('om_hop_5'))
    await router.handleMessage(botMentionEvent('om_hop_6'))
    expect(routed).toHaveLength(3)
    expect(notes).toEqual([
      {
        sender: 'ou_bot_scout',
        text: 'Paused automatic bot-to-bot handoff after 3 consecutive bot turns in this thread. Send a message to continue.'
      }
    ])

    // Any human message in the same thread resets the hop counter.
    await router.handleMessage({
      appId: APP_PIP,
      messageId: 'om_human_resume',
      chatId: 'oc_grp',
      chatType: 'group',
      threadId: 'omt_root',
      rootId: 'om_root',
      msgType: 'text',
      content: JSON.stringify({ text: 'keep going' }),
      senderOpenId: 'ou_owner_ada',
      senderType: 'user',
      mentions: []
    })
    await router.handleMessage(botMentionEvent('om_hop_after_human'))
    expect(routed).toHaveLength(4)

    // clearAppMemory resets hop counters too.
    await router.handleMessage(botMentionEvent('om_hop_after_human_2'))
    await router.handleMessage(botMentionEvent('om_hop_after_human_3'))
    router.clearAppMemory(APP_PIP)
    await router.handleMessage(botMentionEvent('om_hop_after_clear'))
    expect(routed).toHaveLength(7)
  })

  it('lists peer bots in Who-can-ask candidates and runs end-to-end Scout -> Pip handoff in one thread', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lark-handoff-e2e-'))
    dirs.push(dir)

    const sharedChats = [
      {
        chatId: 'oc_handoff',
        name: 'Handoff',
        members: [{ openId: 'ou_owner_ada', name: 'Ada' }],
        bots: [
          { openId: 'ou_bot_scout', name: 'Scout', appId: APP_SCOUT },
          { openId: 'ou_bot_pip', name: 'Pip', appId: APP_PIP }
        ]
      }
    ]
    const server = new FakeLarkServer()
    server.registerApp({
      appId: APP_SCOUT,
      appSecret: 'sec_scout_1',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout',
      chats: sharedChats
    })
    server.registerApp({
      appId: APP_PIP,
      appSecret: 'sec_pip_2',
      botOpenId: 'ou_bot_pip',
      botName: 'Pip',
      chats: sharedChats
    })
    await server.start()
    servers.push(server)

    const linked = new Set<string>()
    const starts: {
      botId: string
      externalId: string
      prompt: string
      askerName?: string
      role?: string
    }[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements only the seam methods LarkBridge calls.
    const seam = {
      watch: () => () => undefined,
      linkedChat: (key: { externalId: string }) =>
        linked.has(key.externalId) ? { sessionId: `sess_${key.externalId}` } : null,
      start: async (
        _host: unknown,
        key: { externalId: string },
        _deliveryId: string,
        input: {
          target: { botId: string }
          prompt: string
          asker?: { name?: string; role: string }
        }
      ) => {
        linked.add(key.externalId)
        starts.push({
          botId: input.target.botId,
          externalId: key.externalId,
          prompt: input.prompt,
          askerName: input.asker?.name,
          role: input.asker?.role
        })
        return { conversation: key, initial: { outcome: 'accepted' as const } }
      },
      send: async () => ({ outcome: 'accepted' as const })
    } as unknown as ExternalConversationSeam

    const rows: JournalConnectorReplyRow[] = []
    const sentKeys: { account: string; deliveryId: string }[] = []
    const journal: ConnectorReplyJournal = {
      read: async () => [...rows],
      readOwed: async (account) =>
        rows.filter((r) => r.account === account && r.fill !== undefined),
      fillOutcomes: async () => true,
      sent: async (keys) => {
        for (const k of keys) {
          sentKeys.push(k)
          const idx = rows.findIndex(
            (r) => r.account === k.account && r.deliveryId === k.deliveryId
          )
          if (idx !== -1) {
            rows.splice(idx, 1)
          }
        }
      }
    }

    const credStore = new LarkCredentialStore(join(dir, 'apps.enc'))
    await credStore.saveApp({
      appId: APP_SCOUT,
      appSecret: 'sec_scout_1',
      region: 'feishu',
      botId: 'bot-scout',
      ownerOpenId: 'ou_owner_ada',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout'
    })
    await credStore.saveApp({
      appId: APP_PIP,
      appSecret: 'sec_pip_2',
      region: 'feishu',
      botId: 'bot-pip',
      ownerOpenId: 'ou_owner_ada',
      botOpenId: 'ou_bot_pip',
      botName: 'Pip'
    })

    const service = new LarkHostService({
      userDataPath: dir,
      getBots: () => [
        makeTestBot({ id: 'bot-scout', name: 'Scout' }),
        makeTestBot({
          id: 'bot-pip',
          name: 'Pip',
          members: [{ id: 'ou_bot_scout', name: 'Scout', source: 'lark', workspaceId: APP_PIP }]
        })
      ],
      seam: () => seam,
      host: () => ({}),
      replyJournal: () => journal,
      credentialStore: credStore,
      stateStore: new LarkStateStore(':memory:'),
      isEnabled: () => true,
      domainOverride: server.baseUrl,
      outboxRetryBaseMs: 20
    })
    services.push(service)
    await service.start()
    await server.waitForClient(APP_SCOUT)
    await server.waitForClient(APP_PIP)

    // Peer bot Scout appears in Pip's Who-can-ask candidates while Pip itself is excluded.
    const { people: candidates } = await listLarkCandidatePeople(service, APP_PIP, '')
    expect(candidates).toEqual(
      expect.arrayContaining([
        { openId: 'ou_owner_ada', name: 'Ada' },
        { openId: 'ou_bot_scout', name: 'Scout' }
      ])
    )
    expect(candidates.some((p) => p.openId === 'ou_bot_pip')).toBe(false)

    // Human asks Scout -> Scout replies mentioning @Pip natively -> Pip receives bot mention and replies in same thread.
    await server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_owner_ada' }, sender_type: 'user' },
      message: {
        message_id: 'om_root_1',
        chat_id: 'oc_handoff',
        chat_type: 'group',
        message_type: 'text',
        content: JSON.stringify({ text: '@_user_1 hand this to Pip' }),
        mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot_scout' }, name: 'Scout' }]
      }
    })
    await vi.waitFor(() => expect(starts).toHaveLength(1))

    rows.push({
      account: larkReplyAccount(APP_SCOUT),
      deliveryId: 'om_root_1',
      conversation: { source: 'lark', externalId: starts[0]!.externalId },
      sessionId: 'sess_1',
      epoch: 'ep_1',
      messageId: 'm_1',
      queued: false,
      fill: {
        outcome: 'answered',
        answerDeliveryId: 'om_root_1',
        prose: '@Pip please run verification.',
        tookMs: 1_000,
        filledAt: 1_700_000_001_000
      }
    })
    service.repliesFilled()
    await vi.waitFor(() => expect(sentKeys).toHaveLength(1))

    const scoutReply = server.ops.find(
      (op) => op.kind === 'reply' && op.targetId === 'om_root_1' && op.msgType === 'text'
    )!
    expect(JSON.parse(scoutReply.content ?? '{}')).toEqual({
      text: '<at user_id="ou_bot_pip">Pip</at> please run verification.'
    })

    // Deliver Scout's native-mention text reply to Pip as Feishu's im.message.receive_v1 bot event.
    await server.pushEvent(APP_PIP, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_bot_scout' }, sender_type: 'bot' },
      message: {
        message_id: scoutReply.messageId,
        root_id: 'om_root_1',
        thread_id: 'omt_om_root_1',
        chat_id: 'oc_handoff',
        chat_type: 'group',
        message_type: 'text',
        content: JSON.stringify({ text: '@_user_1 please run verification.' }),
        mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot_pip' }, name: 'Pip' }]
      }
    })

    await vi.waitFor(() => expect(starts).toHaveLength(2))
    expect(starts[1]).toEqual({
      botId: 'bot-pip',
      externalId: `${APP_PIP}:omt_om_root_1`,
      prompt: 'please run verification.',
      askerName: 'Scout',
      role: 'member'
    })
    // Pip replies inside the shared thread and records the thread root `om_root_1`.
    expect(
      server.ops.some(
        (op) => op.kind === 'reply' && op.targetId === scoutReply.messageId && op.replyInThread
      )
    ).toBe(true)
    expect(service.stateStore.findThread(APP_PIP, { threadId: 'omt_om_root_1' })).toMatchObject({
      threadId: 'omt_om_root_1',
      rootMessageId: 'om_root_1'
    })
  })
})
