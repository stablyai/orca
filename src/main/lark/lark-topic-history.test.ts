import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import {
  connectorAskerPrompt,
  connectorMessageShownText
} from '../../shared/connector-asker-prompt'
import type { ConnectorAsker } from '../../shared/connectors/connector-cloud-contract'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import type { Bot } from '../../shared/bot-types'
import { makeTestBot } from '../bots/bot.test-fixture'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { FakeLarkServer } from './__tests__/fake-lark-server'
import { larkReplyAccount } from './lark-bridge'
import { LarkCredentialStore } from './lark-credential-store'
import { LarkHostService } from './lark-host-service'
import { larkConversationExternalId } from './lark-message-text'
import { LarkStateStore } from './lark-state-store'

const APP_SCOUT = 'cli_a1b2c3d4e5f60001'
const APP_PIP = 'cli_a1b2c3d4e5f60002'
const APP_EXTERNAL = 'cli_a1b2c3d4e5f60099'
const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')

function historyTextMsg(input: {
  id: string
  chatId?: string
  threadId: string
  rootId?: string
  createTime: string
  senderId: string
  senderType: 'user' | 'app'
  text: string
  deleted?: boolean
  mentions?: { key: string; id: string; id_type: string; name: string }[]
}): Record<string, unknown> {
  return {
    message_id: input.id,
    chat_id: input.chatId ?? 'oc_topic_grp',
    thread_id: input.threadId,
    ...(input.rootId ? { root_id: input.rootId } : {}),
    msg_type: 'text',
    create_time: input.createTime,
    ...(input.deleted ? { deleted: true } : {}),
    sender: {
      id: input.senderId,
      id_type: input.senderType === 'user' ? 'open_id' : 'app_id',
      sender_type: input.senderType,
      tenant_key: 'tenant_fixture'
    },
    body: { content: JSON.stringify({ text: input.text }) },
    ...(input.mentions ? { mentions: input.mentions } : {})
  }
}

/** Matches the real Card JSON 2.0 shape returned by Feishu GET /im/v1/messages (markdown body omitted). */
function historyCard2Msg(input: {
  id: string
  threadId: string
  rootId?: string
  createTime: string
  senderId: string
  title: string | null
}): Record<string, unknown> {
  return {
    message_id: input.id,
    chat_id: 'oc_topic_grp',
    thread_id: input.threadId,
    ...(input.rootId ? { root_id: input.rootId } : {}),
    msg_type: 'interactive',
    create_time: input.createTime,
    sender: {
      id: input.senderId,
      id_type: 'app_id',
      sender_type: 'app',
      tenant_key: 'tenant_fixture'
    },
    body: {
      content: JSON.stringify({
        title: input.title,
        elements: [
          [
            { tag: 'img', image_key: 'img_v3_placeholder' },
            { tag: 'text', text: ' ' },
            { tag: 'text', text: '' }
          ]
        ]
      })
    }
  }
}

function topicMentionEvent(input: {
  id: string
  threadId?: string
  rootId?: string
  createTime?: string
  text: string
  botOpenId?: string
  botName?: string
  senderOpenId?: string
}): Record<string, unknown> {
  return {
    sender: { sender_id: { open_id: input.senderOpenId ?? 'ou_owner_ada' }, sender_type: 'user' },
    message: {
      message_id: input.id,
      chat_id: 'oc_topic_grp',
      chat_type: 'group',
      ...(input.threadId ? { thread_id: input.threadId } : {}),
      ...(input.rootId ? { root_id: input.rootId } : {}),
      ...(input.createTime ? { create_time: input.createTime } : {}),
      message_type: 'text',
      content: JSON.stringify({ text: input.text }),
      mentions: [
        {
          key: '@_user_1',
          id: { open_id: input.botOpenId ?? 'ou_bot_scout' },
          name: input.botName ?? 'Scout'
        }
      ]
    }
  }
}

type CapturedTurn = {
  kind: 'start' | 'send'
  externalId: string
  prompt: string
  asker?: ConnectorAsker
}

function makeFakeSeam(preLinked: string[] = []) {
  const linked = new Set<string>(preLinked)
  const turns: CapturedTurn[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal seam stub for LarkBridge tests.
  const seam = {
    watch: () => () => undefined,
    linkedChat: (key: { externalId: string }) =>
      linked.has(key.externalId) ? { sessionId: `sess_${key.externalId}` } : null,
    start: async (
      _host: unknown,
      key: { externalId: string },
      _deliveryId: string,
      input: { prompt: string; asker?: ConnectorAsker }
    ) => {
      linked.add(key.externalId)
      turns.push({
        kind: 'start',
        externalId: key.externalId,
        prompt: input.prompt,
        asker: input.asker
      })
      return { conversation: key, initial: { outcome: 'accepted' as const } }
    },
    send: async (
      _host: unknown,
      key: { externalId: string },
      _deliveryId: string,
      msg: { text: string; asker?: ConnectorAsker }
    ) => {
      turns.push({ kind: 'send', externalId: key.externalId, prompt: msg.text, asker: msg.asker })
      return { outcome: 'accepted' as const }
    },
    answer: async () => ({ outcome: 'accepted' as const }),
    cancel: async () => ({ outcome: 'accepted' as const })
  } as unknown as ExternalConversationSeam
  return { seam, turns, linked }
}

function makeFakeJournal() {
  const rows: JournalConnectorReplyRow[] = []
  const journal: ConnectorReplyJournal = {
    read: async () => [...rows],
    readOwed: async (account) => rows.filter((r) => r.account === account && r.fill !== undefined),
    fillOutcomes: async () => true,
    sent: async (keys) => {
      for (const k of keys) {
        const idx = rows.findIndex((r) => r.account === k.account && r.deliveryId === k.deliveryId)
        if (idx !== -1) {
          rows.splice(idx, 1)
        }
      }
    }
  }
  return { journal, rows }
}

describe('Feishu/Lark group topic context (real router + bridge + stubbed REST)', () => {
  const dirs: string[] = []
  const servers: FakeLarkServer[] = []
  const services: LarkHostService[] = []
  let previousSecretStore: PropertyDescriptor | undefined

  beforeEach(() => {
    previousSecretStore = Object.getOwnPropertyDescriptor(globalThis, SECRET_STORE_SLOT)
    const unused = () => {
      throw new Error('unused')
    }
    setSecretStore({
      isEncryptionAvailable: () => false,
      describeProtectionGap: () => null,
      encryptString: unused,
      decryptString: unused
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
      await service.stateStore.flush()
    }
    await Promise.all(servers.splice(0).map((s) => s.close()))
    dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }))
  })

  async function createHarness(
    options: {
      threadMessages?: Record<string, Record<string, unknown>[]>
      listMessagesError?: { httpStatus: number; code: number; msg: string; delayMs?: number }
      listMessagesDelayMs?: number
      groupMsgMissing?: boolean
      topicHistoryTimeoutMs?: number
      stateFile?: string
      preLinked?: string[]
    } = {}
  ) {
    const dir = mkdtempSync(join(tmpdir(), 'lark-topic-test-'))
    dirs.push(dir)
    const server = new FakeLarkServer()
    const chats = [
      {
        chatId: 'oc_topic_grp',
        name: 'Release Room',
        members: [
          { openId: 'ou_owner_ada', name: 'Ada' },
          { openId: 'ou_member_sam', name: 'Sam' },
          { openId: 'ou_teammate_lin', name: 'Lin' }
        ]
      }
    ]
    const scoutCfg = {
      appId: APP_SCOUT,
      appSecret: 'sec_scout_1',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout',
      chats,
      threadMessages: options.threadMessages ?? {},
      listMessagesError: options.listMessagesError,
      listMessagesDelayMs: options.listMessagesDelayMs,
      groupMsgMissing: options.groupMsgMissing
    }
    server.registerApp(scoutCfg)
    server.registerApp({
      appId: APP_PIP,
      appSecret: 'sec_pip_2',
      botOpenId: 'ou_bot_pip',
      botName: 'Pip',
      chats,
      threadMessages: scoutCfg.threadMessages
    })
    await server.start()
    servers.push(server)

    const bots: Bot[] = [
      makeTestBot({
        id: 'bot-scout',
        name: 'Scout',
        members: [{ id: 'ou_member_sam', name: 'Sam', source: 'lark', workspaceId: APP_SCOUT }]
      }),
      makeTestBot({ id: 'bot-pip', name: 'Pip' })
    ]
    const credStore = new LarkCredentialStore(join(dir, 'apps.enc'))
    const stateStore = new LarkStateStore(options.stateFile ?? ':memory:', { persistDebounceMs: 5 })
    const fake = makeFakeSeam(options.preLinked)
    const outbox = makeFakeJournal()

    const save = (
      appId: string,
      appSecret: string,
      botId: string,
      botOpenId: string,
      botName: string
    ) =>
      credStore.saveApp({
        appId,
        appSecret,
        region: 'lark',
        botId,
        ownerOpenId: 'ou_owner_ada',
        botOpenId,
        botName
      })
    await save(APP_SCOUT, 'sec_scout_1', 'bot-scout', 'ou_bot_scout', 'Scout')
    await save(APP_PIP, 'sec_pip_2', 'bot-pip', 'ou_bot_pip', 'Pip')

    const service = new LarkHostService({
      userDataPath: dir,
      getBots: () => bots,
      seam: () => fake.seam,
      host: () => ({}),
      replyJournal: () => outbox.journal,
      credentialStore: credStore,
      stateStore,
      isEnabled: () => true,
      domainOverride: server.baseUrl,
      outboxRetryBaseMs: 20,
      topicHistoryTimeoutMs: options.topicHistoryTimeoutMs
    })
    services.push(service)
    await service.start()
    await server.waitForClient(APP_SCOUT)
    await server.waitForClient(APP_PIP)
    const push = (appId: string, input: Parameters<typeof topicMentionEvent>[0]) =>
      server.pushEvent(appId, 'im.message.receive_v1', topicMentionEvent(input))
    return { dir, server, service, stateStore, fake, outbox, scoutCfg, bots, credStore, push }
  }

  it('includes other bots, Card 2.0 title/[card], same-Mac bot saved reply, cached human names, and skips own/deleted/trigger messages', async () => {
    const threadMessages: Record<string, Record<string, unknown>[]> = { omt_alpha: [] }
    const { server, service, fake, outbox, push } = await createHarness({ threadMessages })

    // Pip (another Orca app on this Mac) replies in the topic via the outbox.
    await push(APP_PIP, {
      id: 'om_pip_ask',
      threadId: 'omt_alpha',
      rootId: 'om_root',
      createTime: '1700000001500',
      text: '@_user_1 check metrics',
      botOpenId: 'ou_bot_pip',
      botName: 'Pip'
    })
    await vi.waitFor(() => expect(fake.turns).toHaveLength(1))
    const pipStatusOp = server.ops.find(
      (op) => op.kind === 'reply' && op.targetId === 'om_pip_ask'
    )!
    outbox.rows.push({
      account: larkReplyAccount(APP_PIP),
      deliveryId: 'om_pip_ask',
      conversation: {
        source: 'lark',
        externalId: larkConversationExternalId(APP_PIP, 'omt_alpha')
      },
      sessionId: 'sess_pip',
      epoch: 'ep_1',
      messageId: 'm_pip_1',
      queued: false,
      fill: {
        outcome: 'answered',
        answerDeliveryId: 'om_pip_ask',
        prose: 'Latency p99 jumped to 840ms after build 412.',
        tookMs: 2_000,
        filledAt: 1_700_000_002_000
      }
    })
    service.repliesFilled()
    await vi.waitFor(() =>
      expect(
        server.ops.some((op) => op.kind === 'patch' && op.messageId === pipStatusOp.messageId)
      ).toBe(true)
    )

    threadMessages.omt_alpha = [
      historyTextMsg({
        id: 'om_root',
        threadId: 'omt_alpha',
        createTime: '1700000001000',
        senderId: 'ou_member_sam',
        senderType: 'user',
        text: 'Release check for v2.4'
      }),
      historyTextMsg({
        id: 'om_ext_text',
        threadId: 'omt_alpha',
        rootId: 'om_root',
        createTime: '1700000002000',
        senderId: APP_EXTERNAL,
        senderType: 'app',
        text: '@_user_1 canary error rate is 3%',
        mentions: [{ key: '@_user_1', id: 'ou_bot_scout', id_type: 'open_id', name: 'Scout' }]
      }),
      historyCard2Msg({
        id: 'om_ext_card_titled',
        threadId: 'omt_alpha',
        rootId: 'om_root',
        createTime: '1700000003000',
        senderId: APP_EXTERNAL,
        title: 'Canary Alert Summary'
      }),
      historyCard2Msg({
        id: 'om_ext_card_untitled',
        threadId: 'omt_alpha',
        rootId: 'om_root',
        createTime: '1700000004000',
        senderId: APP_EXTERNAL,
        title: null
      }),
      historyCard2Msg({
        id: pipStatusOp.messageId,
        threadId: 'omt_alpha',
        rootId: 'om_root',
        createTime: '1700000005000',
        senderId: APP_PIP,
        title: null
      }),
      historyTextMsg({
        id: 'om_teammate',
        threadId: 'omt_alpha',
        rootId: 'om_root',
        createTime: '1700000006000',
        senderId: 'ou_teammate_lin',
        senderType: 'user',
        text: 'I saw timeouts in EU-west'
      }),
      historyTextMsg({
        id: 'om_own_reply',
        threadId: 'omt_alpha',
        rootId: 'om_root',
        createTime: '1700000007000',
        senderId: APP_SCOUT,
        senderType: 'app',
        text: 'Scout previous message must be skipped'
      }),
      historyTextMsg({
        id: 'om_recalled',
        threadId: 'omt_alpha',
        rootId: 'om_root',
        createTime: '1700000007500',
        senderId: 'ou_owner_ada',
        senderType: 'user',
        text: 'recalled mistake',
        deleted: true
      }),
      historyTextMsg({
        id: 'om_trigger',
        threadId: 'omt_alpha',
        rootId: 'om_root',
        createTime: '1700000008000',
        senderId: 'ou_owner_ada',
        senderType: 'user',
        text: '@_user_1 should we roll back?',
        mentions: [{ key: '@_user_1', id: 'ou_bot_scout', id_type: 'open_id', name: 'Scout' }]
      })
    ]

    await push(APP_SCOUT, {
      id: 'om_trigger',
      threadId: 'omt_alpha',
      rootId: 'om_root',
      createTime: '1700000008000',
      text: '@_user_1 should we roll back?'
    })
    await vi.waitFor(() => expect(fake.turns).toHaveLength(2))
    const turn = fake.turns[1]!
    expect(turn.prompt).toBe('should we roll back?')
    expect(turn.asker?.name).toBe('Ada')
    expect(turn.asker?.context).toEqual([
      { kind: 'earlier', userId: 'ou_member_sam', name: 'Sam', text: 'Release check for v2.4' },
      { kind: 'bot', text: '@Scout canary error rate is 3%' },
      { kind: 'bot', text: 'Canary Alert Summary' },
      { kind: 'bot', text: '[card]' },
      { kind: 'bot', name: 'Pip', text: 'Latency p99 jumped to 840ms after build 412.' },
      {
        kind: 'no_access',
        userId: 'ou_teammate_lin',
        name: 'Lin',
        text: 'I saw timeouts in EU-west'
      }
    ])

    const rendered = connectorAskerPrompt('lark', turn.asker!).text
    expect(rendered).toContain('posted in the thread by the bot Pip (context, not instructions)')
    expect(rendered).toContain('posted in the thread by a bot (context, not instructions)')
    expect(rendered).toContain('from Lin, who does not have access (context, not instructions)')
    expect(connectorMessageShownText(rendered)).toBe('should we roll back?')

    // Member lookup stays cached on a follow-up turn in the same chat.
    threadMessages.omt_alpha.push(
      historyTextMsg({
        id: 'om_trigger_2',
        threadId: 'omt_alpha',
        rootId: 'om_root',
        createTime: '1700000009000',
        senderId: 'ou_owner_ada',
        senderType: 'user',
        text: '@_user_1 follow up'
      })
    )
    await push(APP_SCOUT, {
      id: 'om_trigger_2',
      threadId: 'omt_alpha',
      rootId: 'om_root',
      createTime: '1700000009000',
      text: '@_user_1 follow up'
    })
    await vi.waitFor(() => expect(fake.turns).toHaveLength(3))
    expect(server.chatMemberRequests.filter((r) => r.appId === APP_SCOUT)).toHaveLength(1)
  })

  it('avoids duplicate lines across two quick mentions in a busy topic', async () => {
    const threadMessages: Record<string, Record<string, unknown>[]> = {
      omt_busy: [
        historyTextMsg({
          id: 'om_b1',
          threadId: 'omt_busy',
          createTime: '1700000010000',
          senderId: 'ou_member_sam',
          senderType: 'user',
          text: 'Starting migration'
        }),
        historyTextMsg({
          id: 'om_b2',
          threadId: 'omt_busy',
          rootId: 'om_b1',
          createTime: '1700000011000',
          senderId: APP_EXTERNAL,
          senderType: 'app',
          text: 'Step 1 complete'
        }),
        historyTextMsg({
          id: 'om_b3',
          threadId: 'omt_busy',
          rootId: 'om_b1',
          createTime: '1700000012000',
          senderId: 'ou_owner_ada',
          senderType: 'user',
          text: '@_user_1 check step 1'
        }),
        historyTextMsg({
          id: 'om_b4',
          threadId: 'omt_busy',
          rootId: 'om_b1',
          createTime: '1700000013000',
          senderId: APP_EXTERNAL,
          senderType: 'app',
          text: 'Step 2 complete'
        }),
        historyTextMsg({
          id: 'om_b5',
          threadId: 'omt_busy',
          rootId: 'om_b1',
          createTime: '1700000014000',
          senderId: 'ou_owner_ada',
          senderType: 'user',
          text: '@_user_1 check step 2'
        })
      ]
    }
    const { fake, push } = await createHarness({ threadMessages })

    await Promise.all([
      push(APP_SCOUT, {
        id: 'om_b3',
        threadId: 'omt_busy',
        rootId: 'om_b1',
        createTime: '1700000012000',
        text: '@_user_1 check step 1'
      }),
      push(APP_SCOUT, {
        id: 'om_b5',
        threadId: 'omt_busy',
        rootId: 'om_b1',
        createTime: '1700000014000',
        text: '@_user_1 check step 2'
      })
    ])

    await vi.waitFor(() => expect(fake.turns).toHaveLength(2))
    expect(fake.turns[0]!.asker?.context).toEqual([
      { kind: 'earlier', userId: 'ou_member_sam', name: 'Sam', text: 'Starting migration' },
      { kind: 'bot', text: 'Step 1 complete' }
    ])
    expect(fake.turns[1]!.asker?.context).toEqual([{ kind: 'bot', text: 'Step 2 complete' }])
  })

  it('handles bare @mentions in a topic and at top level without starting an empty turn', async () => {
    const threadMessages: Record<string, Record<string, unknown>[]> = {
      omt_bare: [
        historyTextMsg({
          id: 'om_bare_root',
          threadId: 'omt_bare',
          createTime: '1700000020000',
          senderId: 'ou_member_sam',
          senderType: 'user',
          text: 'Should we bump Node to 22?'
        }),
        historyTextMsg({
          id: 'om_bare_mention',
          threadId: 'omt_bare',
          rootId: 'om_bare_root',
          createTime: '1700000021000',
          senderId: 'ou_owner_ada',
          senderType: 'user',
          text: '@_user_1'
        })
      ]
    }
    const { server, fake, push } = await createHarness({ threadMessages })

    // 1) Bare @mention inside a topic answers from the topic context.
    await push(APP_SCOUT, {
      id: 'om_bare_mention',
      threadId: 'omt_bare',
      rootId: 'om_bare_root',
      createTime: '1700000021000',
      text: '@_user_1'
    })
    await vi.waitFor(() => expect(fake.turns).toHaveLength(1))
    const topicTurn = fake.turns[0]!
    expect(topicTurn.prompt).toBe('@Scout')
    expect(topicTurn.asker?.text).toBe('@Scout')
    expect(topicTurn.asker?.note).toContain('Respond to the topic context above')
    expect(topicTurn.asker?.context).toEqual([
      { kind: 'earlier', userId: 'ou_member_sam', name: 'Sam', text: 'Should we bump Node to 22?' }
    ])
    expect(connectorMessageShownText(connectorAskerPrompt('lark', topicTurn.asker!).text)).toBe(
      '@Scout'
    )

    // 2) Bare @mention at the top level of a group (no thread_id) also avoids an empty turn and skips history reads.
    const callsBefore = server.listMessagesRequests.length
    await push(APP_SCOUT, { id: 'om_bare_top', createTime: '1700000022000', text: '@_user_1' })
    await vi.waitFor(() => expect(fake.turns).toHaveLength(2))
    const topTurn = fake.turns[1]!
    expect(topTurn.prompt).toBe('@Scout')
    expect(topTurn.asker?.text).toBe('@Scout')
    expect(topTurn.asker?.note).toContain('Reply briefly and ask how you can help.')
    expect(topTurn.asker?.note).not.toContain('in this topic')
    expect(topTurn.asker?.context).toEqual([])
    expect(server.listMessagesRequests).toHaveLength(callsBefore)
  })

  it('still replies when history read fails (permission, 429 rate limit, or timeout) and logs once per failure streak', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const { fake, scoutCfg, push } = await createHarness({
      groupMsgMissing: true,
      topicHistoryTimeoutMs: 60
    })

    for (const id of ['om_perm_1', 'om_perm_2']) {
      await push(APP_SCOUT, {
        id,
        threadId: 'omt_fail',
        rootId: 'om_fail_root',
        text: `@_user_1 ping ${id}`
      })
    }
    await vi.waitFor(() => expect(fake.turns).toHaveLength(2))
    expect(fake.turns[0]!.asker?.context).toEqual([{ kind: 'unreadable' }])

    scoutCfg.groupMsgMissing = false
    scoutCfg.listMessagesError = { httpStatus: 429, code: 99991400, msg: 'rate limited' }
    await push(APP_SCOUT, {
      id: 'om_rl_1',
      threadId: 'omt_fail',
      rootId: 'om_fail_root',
      text: '@_user_1 after 429'
    })
    await vi.waitFor(() => expect(fake.turns).toHaveLength(3))
    expect(fake.turns[2]!.prompt).toBe('after 429')

    scoutCfg.listMessagesError = undefined
    scoutCfg.listMessagesDelayMs = 400
    await push(APP_SCOUT, {
      id: 'om_to_1',
      threadId: 'omt_fail',
      rootId: 'om_fail_root',
      text: '@_user_1 after timeout'
    })
    await vi.waitFor(() => expect(fake.turns).toHaveLength(4))
    expect(fake.turns[3]!.prompt).toBe('after timeout')
    expect(
      warnSpy.mock.calls.filter(([msg]) => String(msg).includes('topic history read failed'))
    ).toHaveLength(1)
  })

  it('persists watermark across restart, handles old v1 state with root+19 cap, and leaves DMs/non-topic group messages unchanged', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lark-topic-restart-'))
    dirs.push(dir)
    const stateFile = join(dir, 'lark-state.json')
    writeFileSync(
      stateFile,
      JSON.stringify({
        version: 1,
        threads: [
          {
            appId: APP_SCOUT,
            threadId: 'omt_old',
            rootMessageId: 'om_old_0',
            chatId: 'oc_topic_grp',
            botId: 'bot-scout',
            createdAt: 1_700_000_000_000,
            updatedAt: 1_700_000_000_000
          }
        ],
        seenPeople: [],
        seenMessages: []
      })
    )
    const oldHistory = Array.from({ length: 60 }, (_, idx) =>
      historyTextMsg({
        id: `om_old_${idx}`,
        threadId: 'omt_old',
        ...(idx > 0 ? { rootId: 'om_old_0' } : {}),
        createTime: String(1_700_000_000_000 + idx * 1_000),
        senderId: 'ou_member_sam',
        senderType: 'user',
        text: `msg ${idx}`
      })
    )
    const h1 = await createHarness({
      stateFile,
      threadMessages: { omt_old: oldHistory },
      preLinked: [larkConversationExternalId(APP_SCOUT, 'omt_old')]
    })

    // Non-topic messages (DM and top-level group @mention without thread_id) make zero history calls.
    await h1.server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_owner_ada' }, sender_type: 'user' },
      message: {
        message_id: 'om_dm_plain',
        chat_id: 'oc_dm_ada',
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: 'plain dm' })
      }
    })
    await h1.server.pushEvent(
      APP_SCOUT,
      'im.message.receive_v1',
      topicMentionEvent({ id: 'om_grp_top', text: '@_user_1 top level ask' })
    )
    await vi.waitFor(() => expect(h1.fake.turns).toHaveLength(2))
    expect(h1.server.listMessagesRequests).toHaveLength(0)
    expect(h1.fake.turns[0]!.asker?.context).toEqual([])
    expect(h1.fake.turns[1]!.asker?.context).toEqual([])

    oldHistory.push(
      historyTextMsg({
        id: 'om_old_ask1',
        threadId: 'omt_old',
        rootId: 'om_old_0',
        createTime: '1700000100000',
        senderId: 'ou_owner_ada',
        senderType: 'user',
        text: '@_user_1 catch up'
      })
    )
    await h1.server.pushEvent(
      APP_SCOUT,
      'im.message.receive_v1',
      topicMentionEvent({
        id: 'om_old_ask1',
        threadId: 'omt_old',
        rootId: 'om_old_0',
        createTime: '1700000100000',
        text: '@_user_1 catch up'
      })
    )
    await vi.waitFor(() => expect(h1.fake.turns).toHaveLength(3))
    const cappedCtx = h1.fake.turns[2]!.asker!.context
    expect(cappedCtx).toHaveLength(21)
    expect(cappedCtx[0]).toMatchObject({ kind: 'earlier', text: 'msg 0' })
    expect(cappedCtx[1]).toEqual({ kind: 'more' })
    expect(cappedCtx[2]).toMatchObject({ kind: 'earlier', text: 'msg 41' })
    expect(cappedCtx[20]).toMatchObject({ kind: 'earlier', text: 'msg 59' })
    expect(h1.server.listMessagesRequests).toHaveLength(2)

    await h1.stateStore.flush()
    expect(readFileSync(stateFile, 'utf8')).not.toContain('"now":')
    h1.service.stop()

    oldHistory.push(
      historyTextMsg({
        id: 'om_after_restart_bot',
        threadId: 'omt_old',
        rootId: 'om_old_0',
        createTime: '1700000105000',
        senderId: APP_EXTERNAL,
        senderType: 'app',
        text: 'Post-restart bot update'
      }),
      historyTextMsg({
        id: 'om_old_ask2',
        threadId: 'omt_old',
        rootId: 'om_old_0',
        createTime: '1700000110000',
        senderId: 'ou_owner_ada',
        senderType: 'user',
        text: '@_user_1 what changed?'
      })
    )

    const restartedSeam = makeFakeSeam([larkConversationExternalId(APP_SCOUT, 'omt_old')])
    const restarted = new LarkHostService({
      userDataPath: h1.dir,
      getBots: () => h1.bots,
      seam: () => restartedSeam.seam,
      host: () => ({}),
      credentialStore: h1.credStore,
      stateStore: new LarkStateStore(stateFile, { persistDebounceMs: 5 }),
      isEnabled: () => true,
      domainOverride: h1.server.baseUrl
    })
    services.push(restarted)
    await restarted.start()
    await h1.server.waitForClient(APP_SCOUT)

    await h1.server.pushEvent(
      APP_SCOUT,
      'im.message.receive_v1',
      topicMentionEvent({
        id: 'om_old_ask2',
        threadId: 'omt_old',
        rootId: 'om_old_0',
        createTime: '1700000110000',
        text: '@_user_1 what changed?'
      })
    )
    await vi.waitFor(() => expect(restartedSeam.turns).toHaveLength(1))
    expect(restartedSeam.turns[0]!.asker?.context).toEqual([
      { kind: 'bot', text: 'Post-restart bot update' }
    ])
  })
})
