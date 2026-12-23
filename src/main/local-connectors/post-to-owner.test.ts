// End-to-end tests for desktop post-first (`ownerPlace` + `postToOwner` + `connector.postOwner` + `runtimeReplyInThread`).
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { runtimeReplyInThread } from '../bots/bot-run-result-note'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { createIMessageBridge } from '../imessage/imessage-bridge'
import { FakeLarkServer } from '../lark/__tests__/fake-lark-server'
import { LarkBridge } from '../lark/lark-bridge'
import { resolveLarkOwnerPlace } from '../lark/lark-message-text'
import { LarkRestClient } from '../lark/lark-rest-client'
import type { LarkRouter } from '../lark/lark-router'
import { LarkStateStore } from '../lark/lark-state-store'
import {
  enqueueFilledJournalConnectorReply,
  sentJournalConnectorReplies
} from '../native-chat/agent-session-journal/connector-replies/journal-connector-replies'
import {
  readJournalConnectorReplies,
  readOwedJournalConnectorReplies
} from '../native-chat/agent-session-journal/connector-replies/journal-connector-replies-read'
import { migrateJournalDomainSchema } from '../native-chat/agent-session-journal/journal-domain-schema'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { CONNECTOR_METHODS } from '../runtime/rpc/methods/connectors/connector'
import Database from '../sqlite/sync-database'
import { FakeTelegramServer } from '../telegram/__tests__/fake-telegram-server'
import { resolveTelegramOwnerPlace } from '../telegram/telegram-addressing'
import { TelegramBotApiClient } from '../telegram/telegram-bot-api'
import { TelegramBridge } from '../telegram/telegram-bridge'
import { TelegramStateStore } from '../telegram/telegram-state-store'
import { postToOwner, type PostToOwnerRuntime } from './post-to-owner'

const NOW = 1_800_000_000_000
const BOT = { id: 'bot-wren', name: 'Wren', agent: 'claude' as const, members: [], paused: false }

let dir: string
let db: Database
let journal: ConnectorReplyJournal

function makeJournal(database: Database, readOnly = false): ConnectorReplyJournal {
  return {
    readOnly,
    read: async () => readJournalConnectorReplies(database),
    readOwed: async (account, after, limit) =>
      readOwedJournalConnectorReplies(database, account, after, limit),
    fillOutcomes: async () => false,
    enqueueFilled: async (row) =>
      readOnly ? false : enqueueFilledJournalConnectorReply(database, row),
    sent: async (keys) => sentJournalConnectorReplies(database, keys, NOW)
  }
}

function setJournalHost(j: ConnectorReplyJournal) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: postToOwner reads only the journal outbox.
  setStructuredAgentSessionHost({ deps: { store: { connectorReplies: () => j } } } as never)
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-post-owner-'))
  db = new Database(join(dir, 'journal.db'))
  migrateJournalDomainSchema(db)
  journal = makeJournal(db)
  setJournalHost(journal)
})

afterEach(() => {
  setStructuredAgentSessionHost(null)
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

describe('postToOwner across desktop adapters', () => {
  it('Feishu/Lark: posts first by open_id with no prior DM and drains after offline queue', async () => {
    const appId = 'cli_owner_post_1'
    const ownerOpenId = 'ou_owner_first_1'
    const server = new FakeLarkServer()
    server.registerApp({
      appId,
      appSecret: 'sec_owner_1',
      botOpenId: 'ou_bot_1',
      botName: 'Wren'
    })
    await server.start()
    const stateStore = new LarkStateStore(':memory:')
    const client = new LarkRestClient({
      appId,
      appSecret: 'sec_owner_1',
      region: 'feishu',
      baseUrl: server.baseUrl
    })
    let online = false
    const bridge = new LarkBridge({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: post-first drains without seam events.
      seam: () => null as unknown as ExternalConversationSeam,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: unused by outbox drain.
      host: () => ({}) as never,
      stateStore,
      getClient: () => (online ? client : null),
      listConnectedAppIds: () => [appId],
      getBotNameForApp: () => 'Wren',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: unused by outbox drain.
      getRouter: () => ({}) as LarkRouter,
      replyJournal: () => journal
    })
    try {
      const apps = new Map([[appId, { appId, botId: BOT.id, ownerOpenId }]])
      const runtime: PostToOwnerRuntime = {
        larkHost: {
          ownerPlace: (botId) =>
            resolveLarkOwnerPlace(apps, { getAppsForBot: async () => [] }, stateStore, botId),
          repliesFilled: () => void bridge.drainReplies(appId)
        }
      }
      const res = await postToOwner(runtime, {
        botId: BOT.id,
        postId: 'run-feishu-1',
        text: 'Feishu proactive digest.'
      })
      expect(res).toMatchObject({
        ok: true,
        target: { source: 'lark', label: 'your Feishu / Lark DM' }
      })
      // Duplicate while offline persists a single journal row.
      await postToOwner(runtime, {
        botId: BOT.id,
        postId: 'run-feishu-1',
        text: 'Feishu proactive digest.'
      })
      expect(readJournalConnectorReplies(db)).toHaveLength(1)
      online = true
      await bridge.drainReplies(appId)
      const sends = server.ops.filter((op) => op.kind === 'send')
      expect(sends).toHaveLength(1)
      expect(sends[0]).toMatchObject({
        receiveIdType: 'open_id',
        targetId: ownerOpenId,
        msgType: 'interactive'
      })
      expect(sends[0]?.content).toContain('Feishu proactive digest.')
      expect(sends[0]?.uuid?.length).toBeLessThanOrEqual(45)
    } finally {
      bridge.stopWatching()
      stateStore.close()
      await server.close()
    }
  })

  it('Telegram: posts first to owner DM chat_id without prior DM and drains through shared outbox', async () => {
    const token = '830303:TEST_ONLY_post_first'
    const server = new FakeTelegramServer()
    await server.start()
    server.registerBot(token, { id: 830303, is_bot: true, first_name: 'Wren' })
    const stateStore = new TelegramStateStore(join(dir, 'tg-state.json'))
    const client = new TelegramBotApiClient({ token, apiBaseUrl: server.baseUrl })
    const bridge = new TelegramBridge({
      seam: () => null,
      host: () => ({}),
      stateStore,
      getClient: (id) => (id === '830303' ? client : null),
      listConnectedBotIds: () => ['830303'],
      getBotForTelegramId: () => null,
      replyJournal: () => journal
    })
    try {
      const creds = new Map([
        [
          '830303',
          {
            telegramBotId: '830303',
            botToken: token,
            botUsername: 'wren_bot',
            botId: BOT.id,
            ownerUserId: '500099',
            updatedAt: '2026-12-01T00:00:00Z'
          }
        ]
      ])
      const runtime: PostToOwnerRuntime = {
        telegramHost: {
          ownerPlace: (botId) =>
            resolveTelegramOwnerPlace(creds, { listBots: async () => [] }, stateStore, botId),
          repliesFilled: () => void bridge.drainReplies('830303')
        }
      }
      const res = await postToOwner(runtime, {
        botId: BOT.id,
        postId: 'run-tg-1',
        text: '**Telegram** proactive digest.'
      })
      expect(res).toMatchObject({
        ok: true,
        target: { source: 'telegram', label: 'your Telegram DM' }
      })
      await bridge.drainReplies('830303')
      const sends = server.recordedCalls.filter((c) => c.method === 'sendMessage')
      expect(sends).toHaveLength(1)
      expect(sends[0]?.body.chat_id).toBe(500099)
      expect(String(sends[0]?.body.text)).toContain('<b>Telegram</b> proactive digest.')
    } finally {
      bridge.stopWatching()
      await stateStore.flush()
      await server.close()
    }
  })

  it('iMessage: posts first to owner self-chat even when no chat is linked on the seam', async () => {
    const generation = 'gen-post-first-1'
    const sent: { request?: string; id: string; text: string }[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: bridge reads only signal, watch, and linkedChat.
    const seam = {
      signal: new AbortController().signal,
      watch: () => () => {},
      linkedChat: () => null
    } as unknown as ExternalConversationSeam
    const bridge = createIMessageBridge(
      {
        generation,
        botId: BOT.id,
        owner: 'owner@example.test',
        dedicated: true,
        address: 'owner@example.test',
        accountId: 'acct',
        deliveryUnknown: false,
        pause: null
      },
      {
        bot: () => BOT,
        host: () => ({}),
        seam,
        journal: () => journal,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test transport records reply payloads.
        call: (async (command: {
          kind: string
          reply?: { request?: string; id: string; text: string }
        }) => {
          if (command.kind === 'reply' && command.reply) {
            sent.push(command.reply)
            return { outcome: 'submitted' }
          }
          return { rows: [] }
        }) as never,
        now: () => NOW
      }
    )
    try {
      const runtime: PostToOwnerRuntime = {
        imessageHost: {
          ownerPlace: async (botId) =>
            botId === BOT.id
              ? {
                  source: 'imessage',
                  externalId: `imessage:${generation}`,
                  label: 'your iMessage chat',
                  lastUsedAt: 0
                }
              : null,
          repliesFilled: () => void bridge.drain()
        }
      }
      const res = await postToOwner(runtime, {
        botId: BOT.id,
        postId: 'run-im-1',
        text: 'iMessage proactive digest.'
      })
      expect(res).toMatchObject({
        ok: true,
        target: { source: 'imessage', label: 'your iMessage chat' }
      })
      await bridge.drain()
      expect(sent).toHaveLength(1)
      expect(sent[0]?.request).toBeUndefined()
      expect(sent[0]?.text).toBe('iMessage proactive digest.')
    } finally {
      bridge.stop()
    }
  })

  it('picks the most recently used paired DM when several are paired, and refuses missing or read-only cases', async () => {
    let larkLastSeen = 1_000
    let telegramLastSeen = 2_000
    const runtime: PostToOwnerRuntime = {
      larkHost: {
        ownerPlace: async () => ({
          source: 'lark',
          externalId: 'cli_a:open_id:ou_a',
          label: 'your Feishu / Lark DM',
          lastUsedAt: larkLastSeen
        }),
        repliesFilled: () => {}
      },
      telegramHost: {
        ownerPlace: async () => ({
          source: 'telegram',
          externalId: 'telegram:840404:500100:dm',
          label: 'your Telegram DM',
          lastUsedAt: telegramLastSeen
        }),
        repliesFilled: () => {}
      },
      imessageHost: {
        ownerPlace: async () => ({
          source: 'imessage',
          externalId: 'imessage:gen-1',
          label: 'your iMessage chat',
          lastUsedAt: 0
        }),
        repliesFilled: () => {}
      }
    }

    const pickedTelegram = await postToOwner(runtime, {
      botId: BOT.id,
      postId: 'mru-1',
      text: 'Hello'
    })
    expect(pickedTelegram).toMatchObject({ ok: true, target: { source: 'telegram' } })

    larkLastSeen = 3_000
    const pickedLark = await postToOwner(runtime, {
      botId: BOT.id,
      postId: 'mru-2',
      text: 'Hello again'
    })
    expect(pickedLark).toMatchObject({ ok: true, target: { source: 'lark' } })

    const none = await postToOwner({}, { botId: BOT.id, postId: 'p3', text: 'Hello' })
    expect(none).toMatchObject({ ok: false, reason: 'no_owner_connector' })

    setJournalHost(makeJournal(db, true))
    const readOnly = await postToOwner(runtime, { botId: BOT.id, postId: 'p4', text: 'Hello' })
    expect(readOnly).toMatchObject({ ok: false, reason: 'reply_not_saved' })
  })

  it('connector.postOwner RPC and runtimeReplyInThread route all local connectors through the shared outbox', async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: calling connector.postOwner handler directly.
    const postOwnerHandler = CONNECTOR_METHODS.find((m) => m.name === 'connector.postOwner')!
      .handler as (params: unknown, context: unknown) => Promise<unknown>
    let woken = 0
    const runtime = {
      bots: { enabled: () => true, assertEnabled: () => {}, list: () => [BOT] },
      larkHost: {
        ownerPlace: async (botId: string) =>
          botId === BOT.id
            ? {
                source: 'lark' as const,
                externalId: 'cli_rpc:open_id:ou_rpc',
                label: 'your Feishu / Lark DM',
                lastUsedAt: 100
              }
            : null,
        repliesFilled: () => {
          woken += 1
        }
      },
      telegramHost: {
        ownerPlace: async () => null,
        repliesFilled: () => {
          woken += 1
        }
      },
      imessageHost: {
        ownerPlace: async () => null,
        repliesFilled: () => {
          woken += 1
        }
      }
    }
    await expect(
      postOwnerHandler(
        { botId: BOT.id, postId: 'rpc-1', text: 'From CLI' },
        { runtime, pairedDeviceId: undefined }
      )
    ).resolves.toEqual({ status: 'queued', source: 'lark', place: 'your Feishu / Lark DM' })
    expect(woken).toBeGreaterThan(0)

    // runtimeReplyInThread handles local connectors (Telegram, Lark, iMessage) through the same outbox.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runtimeReplyInThread reads only local drainers / cloud.
    const replyInThread = runtimeReplyInThread(runtime as never)
    for (const conversation of [
      { source: 'telegram', externalId: 'telegram:830303:500099:dm' },
      { source: 'lark', externalId: 'cli_rpc:oc_group_1' },
      { source: 'imessage', externalId: 'imessage:gen-1' }
    ] as const) {
      const res = await replyInThread(
        conversation,
        `rep-${conversation.source}`,
        'Scheduled note',
        'owner'
      )
      expect(res).toEqual({ ok: true, value: {} })
    }
    expect(readJournalConnectorReplies(db)).toHaveLength(4)
  })

  it('refuses connector.postOwner from a look-around session without queuing an outbox row', async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: calling connector.postOwner handler directly.
    const postOwnerHandler = CONNECTOR_METHODS.find((m) => m.name === 'connector.postOwner')!
      .handler as (params: unknown, context: unknown) => Promise<unknown>
    const LOOK_SESSION = '22222222-2222-4222-8222-222222222222'
    const HOME_CHAT = '11111111-1111-4111-8111-111111111111'
    let woken = 0
    const runtime = {
      bots: { enabled: () => true, assertEnabled: () => {}, list: () => [BOT] },
      lookAround: {
        botOfLook: (id: string) => (id === LOOK_SESSION ? BOT.id : null),
        botOfTidyUp: () => null
      },
      larkHost: {
        ownerPlace: async () => ({
          source: 'lark' as const,
          externalId: 'cli_rpc:open_id:ou_rpc',
          label: 'your Feishu / Lark DM',
          lastUsedAt: 100
        }),
        repliesFilled: () => {
          woken += 1
        }
      }
    }
    await expect(
      postOwnerHandler(
        { botId: BOT.id, callerSessionId: HOME_CHAT, postId: 'look-1', text: 'Should not send' },
        {
          runtime,
          pairedDeviceId: undefined,
          orchestrationCaller: {
            address: `orca_session_id:${LOOK_SESSION}`,
            terminalHandle: null,
            paneKey: null,
            orcaSessionId: LOOK_SESSION,
            sessionId: LOOK_SESSION,
            workspaceId: 'w'
          }
        }
      )
    ).rejects.toThrow('Looking around can only read. Suggest this as a next step instead.')

    await expect(
      postOwnerHandler(
        { botId: BOT.id, callerSessionId: LOOK_SESSION, postId: 'look-2', text: 'Should not send' },
        { runtime, pairedDeviceId: undefined }
      )
    ).rejects.toThrow('Looking around can only read. Suggest this as a next step instead.')

    expect(woken).toBe(0)
    expect(readJournalConnectorReplies(db)).toHaveLength(0)
  })
})
