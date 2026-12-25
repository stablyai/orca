// Shared FakeLarkServer + LarkHostService harness for group-topic history tests.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Bot } from '../../../shared/bot-types'
import type { ConnectorAsker } from '../../../shared/connectors/connector-cloud-contract'
import { makeTestBot } from '../../bots/bot.test-fixture'
import type {
  ConversationEvent,
  ConversationWatchListener
} from '../../external-conversations/external-conversation-events'
import { ConversationChain } from '../../external-conversations/external-conversation-chain'
import type { ExternalConversationSeam } from '../../external-conversations/external-conversation-seam'
import { LarkCredentialStore } from '../lark-credential-store'
import { LarkHostService } from '../lark-host-service'
import { LarkStateStore } from '../lark-state-store'
import { FakeLarkServer } from './fake-lark-server'
import { makeFakeJournal } from './fake-reply-journal'

export const APP_SCOUT = 'cli_a1b2c3d4e5f60001'
export const APP_PIP = 'cli_a1b2c3d4e5f60002'
export const APP_EXTERNAL = 'cli_a1b2c3d4e5f60099'

export type CapturedTurn = {
  kind: 'start' | 'send'
  externalId: string
  deliveryId: string
  prompt: string
  asker?: ConnectorAsker
}

export function historyTextMsg(input: {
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
export function historyCard2Msg(input: {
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
            { tag: 'text', text: ' ' }
          ]
        ]
      })
    }
  }
}

export function topicMentionEvent(input: {
  id: string
  threadId?: string
  rootId?: string
  parentId?: string
  createTime?: string
  text: string
  botOpenId?: string
  botName?: string
  senderOpenId?: string
  otherMentions?: { key: string; id: { open_id: string }; name: string }[]
}): Record<string, unknown> {
  return {
    sender: { sender_id: { open_id: input.senderOpenId ?? 'ou_owner_ada' }, sender_type: 'user' },
    message: {
      message_id: input.id,
      chat_id: 'oc_topic_grp',
      chat_type: 'group',
      ...(input.threadId ? { thread_id: input.threadId } : {}),
      ...(input.rootId ? { root_id: input.rootId } : {}),
      ...(input.parentId ? { parent_id: input.parentId } : {}),
      ...(input.createTime ? { create_time: input.createTime } : {}),
      message_type: 'text',
      content: JSON.stringify({ text: input.text }),
      mentions: [
        {
          key: '@_user_1',
          id: { open_id: input.botOpenId ?? 'ou_bot_scout' },
          name: input.botName ?? 'Scout'
        },
        ...(input.otherMentions ?? [])
      ]
    }
  }
}

export function makeFakeSeam(preLinked: string[] = []) {
  const linked = new Set<string>(preLinked)
  const gone = new Set<string>()
  const turns: CapturedTurn[] = []
  const listeners = new Set<ConversationWatchListener>()
  // The real queue, where a message waits and its asker is readied.
  const chain = new ConversationChain(new AbortController().signal)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal seam stub for LarkBridge tests.
  const seam = {
    watch: (_host: unknown, listener: ConversationWatchListener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    linkedChat: (key: { externalId: string }) =>
      linked.has(key.externalId) ? { sessionId: `sess_${key.externalId}` } : null,
    start: async (
      _host: unknown,
      key: { externalId: string },
      deliveryId: string,
      input: { prompt: string; asker?: ConnectorAsker },
      prepare?: () => Promise<ConnectorAsker>
    ) => {
      const { externalId } = key
      const initial = await chain.deliver(externalId, input, prepare, async (ready) => {
        linked.add(externalId)
        gone.delete(externalId)
        const { prompt, asker } = ready
        turns.push({ kind: 'start', externalId, deliveryId, prompt, asker })
        return { outcome: 'accepted' }
      })
      return { conversation: key, initial }
    },
    send: async (
      _host: unknown,
      key: { externalId: string },
      deliveryId: string,
      msg: { text: string; asker?: ConnectorAsker },
      prepare?: () => Promise<ConnectorAsker>
    ) =>
      chain.deliver(key.externalId, msg, prepare, async ({ text: prompt, asker }) => {
        turns.push({ kind: 'send', externalId: key.externalId, deliveryId, prompt, asker })
        if (gone.has(key.externalId)) {
          linked.delete(key.externalId)
          gone.delete(key.externalId)
          return { outcome: 'refused', reason: 'chat_gone' }
        }
        return { outcome: 'accepted' }
      }),
    answer: async () => ({ outcome: 'accepted' as const }),
    cancel: async () => ({ outcome: 'accepted' as const })
  } as unknown as ExternalConversationSeam
  const emit = (event: ConversationEvent) => listeners.forEach((listener) => listener(event))
  return { seam, turns, linked, gone, emit }
}

export type TopicHarnessTracker = {
  dirs: string[]
  servers: FakeLarkServer[]
  services: LarkHostService[]
}

export async function cleanupTopicHarness(tracker: TopicHarnessTracker): Promise<void> {
  for (const service of tracker.services.splice(0)) {
    service.stop()
    await service.stateStore.flush()
  }
  await Promise.all(tracker.servers.splice(0).map((s) => s.close()))
  tracker.dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }))
}

export async function createTopicHarness(
  tracker: TopicHarnessTracker,
  options: {
    threadMessages?: Record<string, Record<string, unknown>[]>
    messagesById?: Record<string, Record<string, unknown>[]>
    listMessagesError?: { httpStatus: number; code: number; msg: string; delayMs?: number }
    listMessagesDelayMs?: number
    groupMsgMissing?: boolean
    chatMembersPageSize?: number
    chatMembersError?: { httpStatus: number; code: number; msg: string }
    extraMembers?: { openId: string; name: string }[]
    scout?: Partial<Parameters<FakeLarkServer['registerApp']>[0]>
    timing?: { topicHistoryTimeoutMs?: number; quietMs?: number }
    stateFile?: string
    preLinked?: string[]
  } = {}
) {
  const dir = mkdtempSync(join(tmpdir(), 'lark-topic-test-'))
  tracker.dirs.push(dir)
  const server = new FakeLarkServer()
  const chats = [
    {
      chatId: 'oc_topic_grp',
      name: 'Release Room',
      members: [
        { openId: 'ou_owner_ada', name: 'Ada' },
        { openId: 'ou_member_sam', name: 'Sam' },
        { openId: 'ou_teammate_lin', name: 'Lin' },
        ...(options.extraMembers ?? [])
      ]
    }
  ]
  const scoutCfg = {
    appId: APP_SCOUT,
    appSecret: 'sec_scout_1',
    botOpenId: 'ou_bot_scout',
    botName: 'Scout',
    chats,
    chatMembersPageSize: options.chatMembersPageSize,
    chatMembersError: options.chatMembersError,
    threadMessages: options.threadMessages ?? {},
    messagesById: options.messagesById,
    listMessagesError: options.listMessagesError,
    listMessagesDelayMs: options.listMessagesDelayMs,
    groupMsgMissing: options.groupMsgMissing,
    ...options.scout
  }
  server.registerApp(scoutCfg)
  server.registerApp({
    appId: APP_PIP,
    appSecret: 'sec_pip_2',
    botOpenId: 'ou_bot_pip',
    botName: 'Pip',
    chats,
    threadMessages: scoutCfg.threadMessages,
    messagesById: options.messagesById
  })
  await server.start()
  tracker.servers.push(server)

  const bots: Bot[] = [
    makeTestBot({
      id: 'bot-scout',
      name: 'Scout',
      larkApps: [
        { appId: APP_SCOUT, region: 'lark', botName: 'Scout', ownerOpenId: 'ou_owner_ada' }
      ],
      members: [{ id: 'ou_member_sam', name: 'Sam', source: 'lark', workspaceId: APP_SCOUT }]
    }),
    makeTestBot({ id: 'bot-pip', name: 'Pip' })
  ]
  const credStore = new LarkCredentialStore(join(dir, 'apps.enc'))
  const stateStore = new LarkStateStore(options.stateFile ?? ':memory:', { persistDebounceMs: 5 })
  const fake = makeFakeSeam(options.preLinked)
  const outbox = makeFakeJournal()
  const save = (a: string, s: string, b: string, o: string, n: string) =>
    credStore.saveApp({
      appId: a,
      appSecret: s,
      region: 'lark',
      botId: b,
      ownerOpenId: 'ou_owner_ada',
      botOpenId: o,
      botName: n
    })
  await Promise.all([
    save(APP_SCOUT, 'sec_scout_1', 'bot-scout', 'ou_bot_scout', 'Scout'),
    save(APP_PIP, 'sec_pip_2', 'bot-pip', 'ou_bot_pip', 'Pip')
  ])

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
    ...options.timing
  })
  tracker.services.push(service)
  await service.start()
  await server.waitForClient(APP_SCOUT)
  await server.waitForClient(APP_PIP)
  const push = (appId: string, input: Parameters<typeof topicMentionEvent>[0]) =>
    server.pushEvent(appId, 'im.message.receive_v1', topicMentionEvent(input))
  return { dir, server, service, stateStore, fake, outbox, scoutCfg, bots, credStore, push }
}
