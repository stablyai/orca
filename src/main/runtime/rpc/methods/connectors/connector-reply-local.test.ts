// `orca bot reply` in a Telegram, Feishu / Lark or iMessage chat: the real connector.reply handler,
// a real journal file's reply outbox and each connector's real drainer, against a fake platform.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { chatPaneKey } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import type { ConnectorReplyJournal } from '../../../../connector-cloud/connector-reply-outbox'
import { connectorPostAttempts } from '../../../../external-conversations/connector-post-attempts'
import type { EndedChatTurn } from '../../../../external-conversations/external-conversation-ended-turn'
import type { ConversationWatchListener } from '../../../../external-conversations/external-conversation-events'
import type { LinkedConversation } from '../../../../external-conversations/external-conversation-links'
import { resolveOriginTurnEnd } from '../../../../external-conversations/external-conversation-origin-turn-end'
import type { ExternalConversationSeam } from '../../../../external-conversations/external-conversation-seam'
import { LocalTurnReplyQueue } from '../../../../external-conversations/local-turn-reply-queue'
import { createIMessageBridge } from '../../../../imessage/imessage-bridge'
import { LarkBridge } from '../../../../lark/lark-bridge'
import { larkConversationExternalId } from '../../../../lark/lark-message-text'
import type { LarkRestClient } from '../../../../lark/lark-rest-client'
import type { LarkRouter } from '../../../../lark/lark-router'
import { LarkStateStore } from '../../../../lark/lark-state-store'
import {
  enqueueFilledJournalConnectorReply,
  sentJournalConnectorReplies
} from '../../../../native-chat/agent-session-journal/connector-replies/journal-connector-replies'
import {
  readJournalConnectorReplies,
  readOwedJournalConnectorReplies
} from '../../../../native-chat/agent-session-journal/connector-replies/journal-connector-replies-read'
import { JournalSqlConnectorReplies } from '../../../../native-chat/agent-session-journal/connector-replies/journal-sql-connector-replies'
import { migrateJournalDomainSchema } from '../../../../native-chat/agent-session-journal/database/journal-domain-schema'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import Database from '../../../../sqlite/sync-database'
import { FakeTelegramServer } from '../../../../telegram/__tests__/fake-telegram-server'
import { TelegramBotApiClient } from '../../../../telegram/telegram-bot-api'
import { TelegramBridge } from '../../../../telegram/telegram-bridge'
import { TelegramStateStore } from '../../../../telegram/telegram-state-store'
import { CONNECTOR_REPLY_CLOUD_FILES } from '../../../../../shared/rpc-contract/connectors/connector-params'
import { mapRuntimeError } from '../../responses/rpc-response'
import { CONNECTOR_METHODS } from './connector'

const CHAT = '66666666-6666-4666-8666-666666666666'
const PANE = chatPaneKey(CHAT)
const BOT = { id: 'bot-wren', folderWorkspaceId: 'folder-wren' }
// After the turn's start (1), as a turn's end always is.
const NOW = 1_800_000_000_000
// Fixed future bound above connectorPostAttempts' wall-clock timestamp so the singleton matches.
const TURN_END = 4_000_000_000_000

type Rig = {
  key: { source: 'telegram' | 'lark' | 'imessage'; externalId: string }
  drainers: { telegramHost?: { repliesFilled(): void }; larkHost?: { repliesFilled(): void } }
  online: { value: boolean }
  /** Lets every drain this rig started finish; iMessage drains on its poll. */
  settle(): Promise<void>
  endTurn(text: string): void
  posts(): string[]
  close(): Promise<void> | void
}

let dir: string
let db: Database
let journal: ConnectorReplyJournal

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-local-reply-'))
  db = new Database(join(dir, 'journal.db'))
  migrateJournalDomainSchema(db)
  journal = {
    read: async () => readJournalConnectorReplies(db),
    readOwed: async (account, after, limit) =>
      readOwedJournalConnectorReplies(db, account, after, limit),
    fillOutcomes: async () => false,
    enqueueFilled: async (row) => enqueueFilledJournalConnectorReply(db, row),
    sent: async (keys) => sentJournalConnectorReplies(db, keys, NOW)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: connector.reply reads only the journal's reply outbox
  setStructuredAgentSessionHost({
    deps: { store: { connectorReplies: () => journal } }
  } as never)
})

afterEach(() => {
  setStructuredAgentSessionHost(null)
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

function watchingSeam(linked: boolean, onSaved?: () => void) {
  const listeners = new Set<ConversationWatchListener>()
  const queue = new LocalTurnReplyQueue({ journal: () => journal, onSaved })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bridges here call only watch and linkedChat
  const seam = {
    signal: new AbortController().signal,
    watch: (_host: unknown, listener: ConversationWatchListener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
        if (listeners.size === 0) {
          queue.dispose()
        }
      }
    },
    linkedChat: () => (linked ? { worktreeId: 'w', sessionId: CHAT } : null)
  } as unknown as ExternalConversationSeam
  const endTurn = (key: Rig['key'], text: string) => {
    const event = {
      kind: 'turn-ended' as const,
      conversation: key,
      paneKey: PANE,
      worktreeId: folderWorkspaceKey(BOT.folderWorkspaceId),
      turnId: 1,
      stopReason: null,
      lastAssistantMessage: text,
      at: NOW,
      origin: 'delivery' as const
    }
    const outboxed = queue.enqueue(event)
    for (const listener of listeners) {
      listener(outboxed ? { ...event, stateOnly: true as const } : event)
    }
  }
  return { seam, endTurn }
}

async function telegramRig(): Promise<Rig> {
  const token = '820202:TEST_ONLY_local_reply'
  const server = new FakeTelegramServer()
  await server.start()
  server.registerBot(token, { id: 820202, is_bot: true, first_name: 'Wren' })
  const stateStore = new TelegramStateStore(join(dir, 'telegram-state.json'))
  const client = new TelegramBotApiClient({ token, apiBaseUrl: server.baseUrl })
  const online = { value: false }
  const key = { source: 'telegram' as const, externalId: 'telegram:820202:500002:dm' }
  let wake: (() => void) | undefined
  const { seam, endTurn } = watchingSeam(true, () => wake?.())
  const bridge = new TelegramBridge({
    seam: () => seam,
    host: () => ({}),
    stateStore,
    getClient: (id) => (online.value && id === '820202' ? client : null),
    listConnectedBotIds: () => ['820202'],
    getBotForTelegramId: () => null,
    replyJournal: () => journal
  })
  wake = () => void bridge.drainReplies()
  bridge.startWatching()
  return {
    key,
    drainers: { telegramHost: { repliesFilled: () => void bridge.drainReplies() } },
    online,
    settle: () => bridge.drainReplies(),
    endTurn: (text) => endTurn(key, text),
    posts: () =>
      server.recordedCalls
        .filter((call) => call.method === 'sendMessage')
        .map((call) => String(call.body.text)),
    close: async () => {
      bridge.stopWatching()
      await stateStore.flush()
      await server.close()
    }
  }
}

async function larkRig(): Promise<Rig> {
  const app = 'cli_f0e1d2c3b4a50001'
  const sent: string[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a direct message's answer only sends a card
  const client = {
    sendMessage: async (input: unknown) => {
      sent.push(JSON.stringify(input))
      return { messageId: `om_${sent.length}` }
    },
    deleteMessage: async () => {}
  } as unknown as LarkRestClient
  const online = { value: false }
  const key = { source: 'lark' as const, externalId: larkConversationExternalId(app, 'oc_wren') }
  let wake: (() => void) | undefined
  const { seam, endTurn } = watchingSeam(true, () => wake?.())
  const store = new LarkStateStore(':memory:')
  const bridge = new LarkBridge({
    seam: () => seam,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these tests never read the host
    host: () => ({}) as never,
    stateStore: store,
    getClient: () => (online.value ? client : null),
    listConnectedAppIds: () => [app],
    getBotNameForApp: () => 'Wren',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: no inbound message reaches the router here
    getRouter: () => ({}) as LarkRouter,
    replyJournal: () => journal
  })
  wake = () => void bridge.drainReplies()
  bridge.startWatching()
  return {
    key,
    drainers: { larkHost: { repliesFilled: () => void bridge.drainReplies() } },
    online,
    settle: () => bridge.drainReplies(),
    endTurn: (text) => endTurn(key, text),
    posts: () => sent,
    close: () => {
      bridge.stopWatching()
      store.close()
    }
  }
}

async function imessageRig(): Promise<Rig> {
  const generation = 'gen-wren'
  const sent: string[] = []
  const online = { value: false }
  const key = { source: 'imessage' as const, externalId: `imessage:${generation}` }
  const { seam, endTurn } = watchingSeam(true)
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
      bot: () => ({
        id: BOT.id,
        name: 'Wren',
        agent: 'claude',
        members: [],
        paused: !online.value
      }),
      host: () => ({}),
      seam,
      journal: () => journal,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bridge reads only rows of a scan and outcome of a reply
      call: (async (command: { kind: string; reply?: { text: string } }) => {
        if (command.kind === 'reply' && command.reply) {
          sent.push(command.reply.text)
          return { outcome: 'submitted' }
        }
        return { rows: [] }
      }) as never,
      now: () => NOW
    }
  )
  return {
    key,
    drainers: {},
    online,
    settle: async () => {
      if (online.value) {
        await bridge.poll()
      }
    },
    endTurn: (text) => endTurn(key, text),
    posts: () => sent,
    close: () => bridge.stop()
  }
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: connector.reply's handler, called with the params and context it reads.
const replyHandler = CONNECTOR_METHODS.find((method) => method.name === 'connector.reply')!
  .handler as (params: unknown, context: unknown) => Promise<unknown>

type ReplyHandler = typeof replyHandler

/** A fresh module graph over the same journal file: nothing this run kept in memory survives, and
 *  no connector module has loaded yet. */
async function restart(): Promise<{ handler: ReplyHandler; stop: () => void }> {
  vi.resetModules()
  const registry =
    await import('../../../../native-chat/agent-session-wire/host/structured-agent-session-registry')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: connector.reply reads only the journal's reply outbox
  registry.setStructuredAgentSessionHost({
    deps: { store: { connectorReplies: () => journal } }
  } as never)
  const { CONNECTOR_METHODS: methods } = await import('./connector')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: connector.reply's handler, as above.
  const handler = methods.find((method) => method.name === 'connector.reply')!
    .handler as ReplyHandler
  return { handler, stop: () => registry.setStructuredAgentSessionHost(null) }
}

function reply(
  rig: Rig,
  replyId: string,
  text: string,
  handler: ReplyHandler = replyHandler,
  sessionId = CHAT
) {
  const runtime = {
    bots: { enabled: () => true, list: () => [BOT] },
    getExternalConversationSeam: () => ({
      replyTarget: () => ({
        key: rig.key,
        turnId: 1,
        worktreeId: folderWorkspaceKey(BOT.folderWorkspaceId),
        bot: { kind: 'bot', botId: BOT.id },
        place: `the ${rig.key.source} chat`
      })
    }),
    getConnectorCloud: () => null,
    ...rig.drainers
  }
  return handler({ sessionId, replyId, text }, { runtime })
}

function backgroundFollowupWords(
  key: Rig['key'],
  sessionId: string,
  text: string,
  turnStartedAt: number,
  endedAt: number
): string | null {
  const paneKey = chatPaneKey(sessionId)
  const linked: LinkedConversation = {
    workspace: { worktreeId: folderWorkspaceKey(BOT.folderWorkspaceId), sshHostId: null },
    link: {
      ...key,
      sessionId,
      agent: 'claude',
      paneKey,
      bot: { kind: 'bot', botId: BOT.id },
      createdAt: 1
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resolveOriginTurnEnd reads only originOpener and turn prose/timing fields.
  const originOpener = {
    itemId: 'u-origin',
    revision: 1,
    sequence: 1,
    observedAt: 1,
    body: {
      kind: 'message',
      role: 'user',
      origin: 'connector',
      connectorConversation: key,
      connectorDelivery: { account: 'acct-wren', conversation: key, deliveryId: 'del-origin' },
      blocks: [{ type: 'text', text: 'check status' }]
    }
  } as AgentJournalRenderItem
  const turn: EndedChatTurn = {
    turnItemId: 't-followup',
    turnStartedAt,
    turnBotProse: text,
    originOpener
  }
  return resolveOriginTurnEnd({
    turn,
    linked,
    origin: 'local',
    paneKey,
    ended: { turnId: turnStartedAt, at: endedAt }
  }).words('not-covered')
}

it.each([
  ['telegram', telegramRig],
  ['lark', larkRig],
  ['imessage', imessageRig]
])('%s: a reply posts once, before the final message it was queued ahead of', async (_, make) => {
  const rig = await make()
  try {
    const queued = { status: 'queued', place: `the ${rig.key.source} chat`, local: true }
    // Offline: the reply and the turn's final message both wait in the outbox.
    await expect(reply(rig, `reply-${rig.key.source}`, 'halfway there')).resolves.toEqual(queued)
    await expect(reply(rig, `reply-${rig.key.source}`, 'halfway there')).resolves.toEqual(queued)
    // The same reply id again after a restart, still offline: the journal holds one row.
    const restarted = await restart()
    try {
      await expect(
        reply(rig, `reply-${rig.key.source}`, 'halfway there', restarted.handler)
      ).resolves.toEqual(queued)
    } finally {
      restarted.stop()
    }
    rig.endTurn('all done')
    await vi.waitFor(() => expect(readJournalConnectorReplies(db)).toHaveLength(2))
    rig.online.value = true
    await rig.settle()
    await rig.settle()
    // A CLI retry after the post went out posts nothing more.
    await expect(reply(rig, `reply-${rig.key.source}`, 'halfway there')).resolves.toEqual(queued)
    await rig.settle()
    const posts = rig.posts()
    expect(posts).toHaveLength(2)
    expect(posts[0]).toContain('halfway there')
    expect(posts[1]).toContain('all done')
  } finally {
    await rig.close()
  }
})

it('a duplicate of a reply still being written shares its refusal, and a retry then queues it', async () => {
  const rig = await telegramRig()
  const enqueue = journal.enqueueFilled!
  try {
    let fail: (error: Error) => void = () => {}
    journal.enqueueFilled = () => new Promise((_, reject) => (fail = reject))
    const first = reply(rig, 'reply-concurrent', 'halfway there')
    const second = reply(rig, 'reply-concurrent', 'halfway there')
    fail(new Error('journal_write_failed'))
    await expect(first).rejects.toThrow('journal_write_failed')
    await expect(second).rejects.toThrow('journal_write_failed')
    journal.enqueueFilled = enqueue
    await expect(reply(rig, 'reply-concurrent', 'halfway there')).resolves.toMatchObject({
      status: 'queued'
    })
    rig.online.value = true
    await rig.settle()
    expect(rig.posts()).toEqual([expect.stringContaining('halfway there')])
  } finally {
    journal.enqueueFilled = enqueue
    await rig.close()
  }
})

it('read-only journal: reply fails without recording an attempt, and the turn-end final message still posts', async () => {
  const sessionId = '77777777-7777-4777-8777-777777777771'
  const paneKey = chatPaneKey(sessionId)
  const serialize = vi.fn()
  const readOnlyJournal = new JournalSqlConnectorReplies({
    readOnly: true,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: readOnlyJournal returns early before serialize or readers on enqueueFilled
    readers: {
      database: async () => ({ kind: 'connector-replies', rows: readJournalConnectorReplies(db) })
    } as never,
    serialize
  })
  journal = readOnlyJournal
  const rig = await telegramRig()
  try {
    const failed = await reply(
      rig,
      'reply-readonly',
      'halfway there',
      replyHandler,
      sessionId
    ).then(
      () => null,
      (error: unknown) => error
    )
    expect(failed).toBeInstanceOf(Error)
    expect(failed instanceof Error ? failed.message : null).toBe('reply_not_saved')
    expect(mapRuntimeError('req-1', { runtimeId: 'rt-1' }, failed)).toMatchObject({
      ok: false,
      error: { code: 'reply_not_saved' }
    })
    expect(serialize).not.toHaveBeenCalled()
    expect(readJournalConnectorReplies(db)).toHaveLength(0)
    expect(connectorPostAttempts.tried(paneKey, 'reply-readonly')).toBe(false)
    const finalWords = backgroundFollowupWords(rig.key, sessionId, 'all done', 1, TURN_END)
    expect(finalWords).toBe('all done')
    rig.online.value = true
    rig.endTurn(finalWords!)
    await vi.waitFor(() => expect(rig.posts()).toEqual([expect.stringContaining('all done')]))
  } finally {
    await rig.close()
  }
})

it('save rejects while a background follow-up turn ends: final message still posts', async () => {
  const sessionId = '77777777-7777-4777-8777-777777777772'
  const paneKey = chatPaneKey(sessionId)
  const rig = await telegramRig()
  const enqueue = journal.enqueueFilled!
  try {
    let rejectSave: (error: Error) => void = () => {}
    let saveStarted = false
    journal.enqueueFilled = (row) => {
      if (!saveStarted) {
        saveStarted = true
        return new Promise<boolean>((_, reject) => {
          rejectSave = reject
        })
      }
      return enqueue(row)
    }
    rig.online.value = true
    const pending = reply(rig, 'reply-window', 'halfway there', replyHandler, sessionId)
    expect(saveStarted).toBe(true)
    // Turn ends while the explicit reply write is still unsettled: attempt is not recorded yet.
    const finalWords = backgroundFollowupWords(rig.key, sessionId, 'final answer', 1, TURN_END)
    expect(finalWords).toBe('final answer')
    rig.endTurn(finalWords!)
    rejectSave(new Error('journal_write_failed'))
    await expect(pending).rejects.toThrow('journal_write_failed')
    expect(connectorPostAttempts.tried(paneKey, 'reply-window')).toBe(false)
    await vi.waitFor(() => expect(rig.posts()).toEqual([expect.stringContaining('final answer')]))
  } finally {
    journal.enqueueFilled = enqueue
    await rig.close()
  }
})

it('happy path background follow-up: queued reply suppresses trailing prose so nothing posts twice', async () => {
  const sessionId = '77777777-7777-4777-8777-777777777773'
  const paneKey = chatPaneKey(sessionId)
  const rig = await telegramRig()
  try {
    await expect(
      reply(rig, 'reply-bg-happy', 'halfway there', replyHandler, sessionId)
    ).resolves.toEqual({ status: 'queued', place: 'the telegram chat', local: true })
    expect(connectorPostAttempts.tried(paneKey, 'reply-bg-happy')).toBe(true)
    expect(backgroundFollowupWords(rig.key, sessionId, 'trailing prose', 1, TURN_END)).toBeNull()
    rig.online.value = true
    await rig.settle()
    expect(rig.posts()).toEqual([expect.stringContaining('halfway there')])
  } finally {
    await rig.close()
  }
})

it('redirects cloud (Slack/Discord) --file replies even in a bot Chat while keeping bot_chat_reply for text and local files', async () => {
  const invoke = (
    key: { source: 'slack' | 'discord' | 'lark'; externalId: string },
    params: { text?: string; files?: { path: string; name: string }[] }
  ) =>
    replyHandler(
      { sessionId: CHAT, replyId: 'rep-cloud-chat', ...params },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow runtime stub for connector.reply refusal ordering
      {
        runtime: {
          bots: { enabled: () => true, list: () => [BOT] },
          getExternalConversationSeam: () => ({
            replyTarget: () => ({
              key,
              place: `the ${key.source} chat`,
              turnId: 1,
              worktreeId: folderWorkspaceKey(BOT.folderWorkspaceId),
              bot: { kind: 'bot-chat', botId: BOT.id }
            })
          })
        }
      } as never
    )

  const file = [{ path: '/tmp/chart.png', name: 'chart.png' }]
  for (const key of [
    { source: 'slack' as const, externalId: 'T1:D1:1712.1:UBOT' },
    { source: 'discord' as const, externalId: 'G1:C1:M1:UBOT' }
  ]) {
    const redirected = await invoke(key, { files: file }).catch((e: unknown) => e)
    expect(mapRuntimeError('req-1', { runtimeId: 'rt-1' }, redirected)).toMatchObject({
      ok: false,
      error: { code: CONNECTOR_REPLY_CLOUD_FILES }
    })
    await expect(invoke(key, { text: 'plain update' })).rejects.toThrow('bot_chat_reply')
  }
  await expect(
    invoke(
      { source: 'lark', externalId: larkConversationExternalId('app-1', 'oc-1') },
      { files: file }
    )
  ).rejects.toThrow('bot_chat_reply')
})
