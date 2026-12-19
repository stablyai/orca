// End-to-end wiring tests for Slack question-card ordering across BotItemSlackDrain,
// runtimeSlackDrainReplyPending, ConnectorTurnEvents, ChatTurns, and SQLite journal_connector_replies.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { CONNECTOR_ITEM_ASK_CARD_FEATURE } from '../../shared/connector-cloud-features'
import { CONNECTOR_REPLIES_OUTBOX_FEATURE } from '../../shared/connectors/connector-cloud-contract'
import type { ConnectorItemAskSyncRequest } from '../../shared/connector-item-ask-contract'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { ConnectorTurnEvents } from '../connector-cloud/connector-turn-events'
import { chatPaneKey } from '../external-conversations/external-conversation-chat'
import { ChatTurns } from '../external-conversations/external-conversation-chat-turns'
import type { EndedChatTurn } from '../external-conversations/external-conversation-ended-turn'
import { sentJournalConnectorReplies } from '../native-chat/agent-session-journal/connector-replies/journal-connector-replies'
import {
  hasUnsentJournalConnectorReply,
  readOwedJournalConnectorReplies
} from '../native-chat/agent-session-journal/connector-replies/journal-connector-replies-read'
import { ensureJournalConnectorRepliesSchema } from '../native-chat/agent-session-journal/connector-replies/journal-connector-replies-schema'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import Database from '../sqlite/sync-database'
import { runtimeSlackDrainReplyPending } from './bot-item-question-origin-runtime'
import { BotItemSlackDrain } from './bot-item-slack-drain'
import type { BotItemBotActor } from './bot-items-input'
import type { BotItemsRemote } from './bot-items-ops'
import { BotItemsStore } from './bot-items-store'

const BOT: BotItemBotActor = { kind: 'bot', botId: 'bot-1', chatId: 'chat-root-1' }
const SESSION_ID = 'sess-1'
const PANE_KEY = chatPaneKey(SESSION_ID)
const THREAD_ID = 'T1:C1:1700.1:UBOT1'
const LINK: ExternalConversationLink = {
  source: 'slack',
  externalId: THREAD_ID,
  sessionId: SESSION_ID,
  agent: 'claude',
  paneKey: PANE_KEY,
  bot: { kind: 'bot', botId: BOT.botId },
  createdAt: 0
}

const dirs: string[] = []
afterEach(() => {
  setStructuredAgentSessionHost(null)
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }))
})

const tick = async (n = 30) => {
  for (let i = 0; i < n; i++) {
    await new Promise((r) => setImmediate(r))
  }
}

const remoteOf = (store: BotItemsStore): BotItemsRemote =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Proxy delegates every BotItemsRemote method to BotItemsStore in tests.
  new Proxy(
    {},
    {
      get: (_t, prop: string | symbol) =>
        prop === 'then'
          ? undefined
          : async (...a: unknown[]) => {
              const fn = Reflect.get(store, prop)
              return typeof fn === 'function' ? fn.apply(store, a) : undefined
            }
    }
  ) as BotItemsRemote

function createHarness() {
  const dir = mkdtempSync(join(tmpdir(), 'orca-slack-order-e2e-'))
  dirs.push(dir)
  const db = new Database(join(dir, 'journal.db'))
  ensureJournalConnectorRepliesSchema(db)
  const store = BotItemsStore.open(join(dir, 'bot-items.sqlite'), { slackIntentsEnabled: true })

  let working = false
  let nowMs = 10_000
  const syncs: ConnectorItemAskSyncRequest[] = []
  const timers: { run: () => void; canceled: boolean }[] = []
  let drain!: BotItemSlackDrain

  const chats = new ChatTurns({
    setTimer: () => ({ cancel: () => {} }),
    now: () => 2000,
    workerActivities: async () => null,
    linkedFor: () => ({ link: LINK, workspace: { worktreeId: 'wt-1', sshHostId: null } }),
    emit: () => {},
    readHookRow: () => ({
      paneKey: PANE_KEY,
      state: working ? 'working' : 'done',
      prompt: '',
      connectionId: null,
      receivedAt: 1000,
      stateStartedAt: 1000,
      structuredHost: 'owned'
    }),
    pendingPrompt: () => null,
    chatTurnOrigin: () => 'local',
    chatTurnDelivered: () => false,
    chatTurnDelivery: () => undefined,
    chatTurnWaiting: () => false,
    runningTurnReported: () => true,
    workLinks: async () => [],
    promptsAudience: () => true,
    turnOpener: () => null,
    keepAdoptedTurn: () => {},
    turnStartedAt: () => null,
    turnEndSettled: (externalId) => drain.onConversationSettled(externalId)
  })

  const events = new ConnectorTurnEvents(dir, 'acct-1', undefined, {
    journal: () => ({
      read: async () => [],
      readOwed: async (account, after, limit) =>
        readOwedJournalConnectorReplies(db, account, after, limit),
      fillOutcomes: async () => false,
      sent: async (keys) => sentJournalConnectorReplies(db, keys, 999)
    }),
    onOwed: () => {},
    onRepliesSettled: (externalId) => drain.onConversationSettled(externalId),
    post: async () => ({ ok: true, value: {} }),
    hostName: () => 'laptop'
  })
  events.useCloudFeatures(new Set([CONNECTOR_REPLIES_OUTBOX_FEATURE]))
  events.useReplyFlush(() => {})

  const installHost = () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Minimal structured host surface exercised by runtimeSlackDrainReplyPending.
    setStructuredAgentSessionHost({
      publishedWork: (id: string) =>
        id === SESSION_ID ? { working, activeTurn: working ? { turnId: 't1' } : null } : undefined,
      deps: {
        store: {
          connectorReplies: () => ({
            unsentAnswer: async (
              sessionId: string,
              conversation: { source: string; externalId: string },
              turnStartedAt?: number,
              options?: { account?: string; excludeDeliveryIds?: readonly string[] }
            ) => hasUnsentJournalConnectorReply(db, sessionId, conversation, turnStartedAt, options)
          })
        }
      }
    } as never)
  }
  installHost()

  const runtime = {
    getExternalConversationSeam: () => ({ turnBusy: (paneKey: string) => chats.turnBusy(paneKey) }),
    getConnectorCloud: () => ({
      signedInAccount: () => 'acct-1',
      replyOrTurnEndPending: (conv: { source: string; externalId: string }) =>
        events.replyOrTurnEndPending(conv),
      setAsideReplyIds: () => events.setAsideReplyIds()
    })
  }

  drain = new BotItemSlackDrain({
    enabled: () => true,
    existingStore: async () => remoteOf(store),
    accountId: () => 'acct-1',
    hostId: () => 'host-1',
    cloudFeatures: () => new Set([CONNECTOR_ITEM_ASK_CARD_FEATURE]),
    bot: (id) =>
      id === BOT.botId
        ? { id, paused: false, notifications: { needsPermission: true } }
        : undefined,
    linkOfChat: async () => LINK,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Harness passes the exact runtime subset required by runtimeSlackDrainReplyPending.
    replyPending: runtimeSlackDrainReplyPending(runtime as never),
    sync: async (req) => (
      syncs.push(req),
      { ok: true, value: { status: 'posted', cycle: req.cycle, revision: req.revision } }
    ),
    note: async () => {},
    warn: () => {},
    now: () => nowMs,
    retryDelaysMs: [50, 100],
    setTimer: (run) => {
      const entry = { run, canceled: false }
      timers.push(entry)
      return { cancel: () => void (entry.canceled = true) }
    }
  })

  const ask = (comment: string) => {
    const uid = store.add(
      {
        ownerBotId: BOT.botId,
        chatId: BOT.chatId,
        source: { kind: 'thread', title: '#eng' },
        title: 'Question',
        status: 'working',
        links: [],
        startedIn: 'https://app.slack.com/client/T1/C1/thread/C1-1700.1',
        slackOrigin: {
          accountId: 'acct-1',
          hostId: 'host-1',
          botId: BOT.botId,
          rootChatId: BOT.chatId,
          source: 'slack',
          externalId: THREAD_ID
        }
      },
      BOT,
      1000
    ).uid
    store.set(uid, { status: 'needs_you', comment }, BOT, 1100)
    return uid
  }

  const insertReply = (account: string, deliveryId: string) =>
    db
      .prepare(
        `INSERT INTO journal_connector_replies
          (account,delivery_id,source,external_id,session_id,epoch,message_id,queued,outcome,answer_delivery_id,prose,filled_at,turn_started_at)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`
      )
      .run(
        account,
        deliveryId,
        'slack',
        THREAD_ID,
        SESSION_ID,
        'e',
        'm1',
        0,
        'answered',
        deliveryId,
        'Answer.',
        1,
        5
      )

  return {
    store,
    chats,
    events,
    drain,
    syncs,
    timers,
    ask,
    insertReply,
    installHost,
    advance: (ms: number) => {
      nowMs += ms
      timers.filter((e) => !e.canceled).forEach((t) => ((t.canceled = true), t.run()))
    },
    setWorking: (v: boolean) => void (working = v),
    dispose: () => {
      events.clear()
      drain.dispose()
      store.dispose()
      db.close()
    }
  }
}

describe('Slack question-card ordering end-to-end wiring', () => {
  it('waits across live work, async ChatTurns settlement, and outbox reply delivery before posting the card', async () => {
    const h = createHarness()
    h.setWorking(true)
    h.chats.observe(PANE_KEY)
    const uid = h.ask('Deploy to prod?')
    h.drain.nudge()
    await tick()
    expect(h.syncs).toEqual([])

    let resolveTurn!: (turn: EndedChatTurn) => void
    h.setWorking(false)
    h.chats.news({
      kind: 'turn-ended',
      sessionId: SESSION_ID,
      outcome: 'success',
      readTurn: () => new Promise<EndedChatTurn>((resolve) => void (resolveTurn = resolve)),
      at: 2000
    })
    h.drain.nudge()
    await tick()
    expect(h.syncs).toEqual([])

    h.insertReply('acct-1', 'd-live')
    await h.events.drainReplies()
    resolveTurn({ lastAssistantMessage: 'All checks passed.' })
    await tick()
    expect(h.syncs).toEqual([])

    const head = h.events.next(1)!
    expect(head.batch.map((e) => e.kind)).toEqual(['reply'])
    h.events.accepted(head.stamp)
    await tick()
    expect(h.syncs).toEqual([expect.objectContaining({ itemUid: uid, state: 'open' })])
    expect(h.store.slackIntentsDirty()).toEqual([])
    h.dispose()
  })

  it('unblocks the card when cloud refuses a reply with 400 and ignores another account unsent rows', async () => {
    const h = createHarness()
    h.insertReply('acct-other', 'd-other')
    h.insertReply('acct-1', 'd-refused')
    const uid = h.ask('Ship A?')
    await h.events.drainReplies()
    h.drain.nudge()
    await tick()
    expect(h.syncs).toEqual([])

    const head = h.events.next(1)!
    h.events.refused(head.stamp, {
      ok: false,
      status: 400,
      error: 'invalid_request',
      retryAfterMs: null
    })
    await tick()
    expect(h.events.setAsideReplyIds()).toEqual(['d-refused'])
    expect(h.syncs).toEqual([expect.objectContaining({ itemUid: uid, state: 'open' })])
    expect(h.store.slackIntentsDirty()).toEqual([])
    h.dispose()
  })

  it('fails closed and retries via backoff when the structured session host is unavailable', async () => {
    const h = createHarness()
    setStructuredAgentSessionHost(null)
    const uid = h.ask('Confirm rollout?')
    h.drain.nudge()
    await tick()
    expect(h.syncs).toEqual([])
    expect(h.timers.filter((t) => !t.canceled)).toHaveLength(1)

    h.installHost()
    h.advance(50)
    await tick()
    expect(h.syncs).toEqual([expect.objectContaining({ itemUid: uid, state: 'open' })])
    expect(h.store.slackIntentsDirty()).toEqual([])
    h.dispose()
  })
})
