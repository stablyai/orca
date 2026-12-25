// End-to-end wiring: BotItemSlackDrain + runtimeSlackDrainReplyPending + ConnectorTurnEvents + ChatTurns + SQLite journal_connector_replies.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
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
const [SESSION, THREAD] = ['sess-1', 'T1:C1:1700.1:UBOT1']
const PANE = chatPaneKey(SESSION)
const LINK: ExternalConversationLink = {
  source: 'slack',
  externalId: THREAD,
  sessionId: SESSION,
  agent: 'claude',
  paneKey: PANE,
  bot: { kind: 'bot', botId: BOT.botId },
  createdAt: 0
}
const [noop, nil, yes, no] = [() => {}, () => null, () => true, () => false]
const tick = async () => {
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setImmediate(r))
  }
}
afterEach(() => setStructuredAgentSessionHost(null))

it('orders Slack cards behind live work, ChatTurns settlement, outbox delivery, 400 refusal, other accounts, and missing host', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-slack-order-e2e-'))
  const db = new Database(join(dir, 'journal.db'))
  ensureJournalConnectorRepliesSchema(db)
  const store = BotItemsStore.open(join(dir, 'bot-items.sqlite'), { slackIntentsEnabled: true })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Proxy delegates BotItemsRemote calls to BotItemsStore in tests.
  const remote = new Proxy(
    {},
    {
      get: (_t, p) =>
        p === 'then'
          ? undefined
          : async (...a: unknown[]) => {
              const fn = Reflect.get(store, p)
              return typeof fn === 'function' ? fn.apply(store, a) : undefined
            }
    }
  ) as BotItemsRemote
  let [working, nowMs, failSent] = [false, 10_000, false]
  const syncs: ConnectorItemAskSyncRequest[] = []
  const timers: { run: () => void; canceled: boolean }[] = []
  let drain!: BotItemSlackDrain

  const chats = new ChatTurns({
    setTimer: () => ({ cancel: noop }),
    now: () => 2000,
    workerActivities: async () => null,
    linkedFor: () => ({ link: LINK, workspace: { worktreeId: 'wt-1', sshHostId: null } }),
    emit: noop,
    readHookRow: () => ({
      paneKey: PANE,
      state: working ? 'working' : 'done',
      prompt: '',
      connectionId: null,
      receivedAt: 1000,
      stateStartedAt: 1000,
      structuredHost: 'owned'
    }),
    pendingPrompt: nil,
    chatTurnOrigin: () => 'local',
    chatTurnDelivered: no,
    chatTurnDelivery: () => undefined,
    chatTurnWaiting: no,
    runningTurnReported: yes,
    workLinks: async () => [],
    promptsAudience: yes,
    turnOpener: nil,
    asyncQuestionOpener: nil,
    keepAdoptedTurn: noop,
    turnStartedAt: nil,
    turnEndSettled: (id) => drain.onConversationSettled(id)
  })
  const events = new ConnectorTurnEvents(dir, 'acct-1', undefined, {
    journal: () => ({
      read: async () => [],
      readOwed: async (a, after, lim) => readOwedJournalConnectorReplies(db, a, after, lim),
      fillOutcomes: async () => false,
      sent: async (keys) => {
        if (failSent) {
          throw new Error('journal busy')
        }
        sentJournalConnectorReplies(db, keys, 999)
      }
    }),
    onOwed: noop,
    onRepliesSettled: (id) => drain.onConversationSettled(id),
    post: async () => ({ ok: true, value: {} }),
    hostName: () => 'laptop'
  })
  events.useCloudFeatures(new Set([CONNECTOR_REPLIES_OUTBOX_FEATURE]))
  events.useReplyFlush(noop)

  type UnsentArgs =
    Parameters<typeof hasUnsentJournalConnectorReply> extends [unknown, ...infer R] ? R : never
  const installHost = () =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Minimal structured host surface exercised by runtimeSlackDrainReplyPending.
    setStructuredAgentSessionHost({
      publishedWork: (id: string) =>
        id === SESSION ? { working, activeTurn: working ? { turnId: 't1' } : null } : undefined,
      deps: {
        store: {
          connectorReplies: () => ({
            unsentAnswer: async (...a: UnsentArgs) => hasUnsentJournalConnectorReply(db, ...a)
          })
        }
      }
    } as never)
  installHost()

  const runtime = {
    getExternalConversationSeam: () => ({ turnBusy: (k: string) => chats.turnBusy(k) }),
    getConnectorCloud: () => ({
      signedInAccount: () => 'acct-1',
      replyOrTurnEndPending: (c: { source: string; externalId: string }) =>
        events.replyOrTurnEndPending(c),
      setAsideReplyIds: () => events.setAsideReplyIds()
    })
  }
  drain = new BotItemSlackDrain({
    enabled: yes,
    existingStore: async () => remote,
    accountId: () => 'acct-1',
    knownAccountId: () => 'acct-1',
    hostId: () => 'host-1',
    cloudFeatures: () => new Set([CONNECTOR_ITEM_ASK_CARD_FEATURE]),
    bot: (id) =>
      id === BOT.botId
        ? { id, paused: false, notifications: { needsPermission: true } }
        : undefined,
    linkOfChat: async () => LINK,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Passes the exact runtime subset required by runtimeSlackDrainReplyPending.
    replyPending: runtimeSlackDrainReplyPending(runtime as never),
    sync: async (r) => (
      syncs.push(r),
      { ok: true, value: { status: 'posted', cycle: r.cycle, revision: r.revision } }
    ),
    note: async () => {},
    warn: noop,
    now: () => nowMs,
    retryDelaysMs: [50, 100],
    setTimer: (run) => {
      const e = { run, canceled: false }
      return (timers.push(e), { cancel: () => void (e.canceled = true) })
    }
  })

  const ask = (comment: string) => {
    const { uid } = store.add(
      {
        ownerBotId: BOT.botId,
        chatId: BOT.chatId,
        source: { kind: 'thread', title: '#eng' },
        title: 'Q',
        status: 'working',
        links: [],
        startedIn: 'https://app.slack.com/client/T1/C1/thread/C1-1700.1',
        slackOrigin: {
          accountId: 'acct-1',
          hostId: 'host-1',
          botId: BOT.botId,
          rootChatId: BOT.chatId,
          source: 'slack',
          externalId: THREAD
        }
      },
      BOT,
      1000
    )
    return (store.set(uid, { status: 'needs_you', comment }, BOT, 1100), uid)
  }
  const replyRow = (acct: string, id: string) =>
    db
      .prepare(
        `INSERT INTO journal_connector_replies (account,delivery_id,source,external_id,session_id,epoch,message_id,queued,outcome,answer_delivery_id,prose,filled_at,turn_started_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`
      )
      .run(acct, id, 'slack', THREAD, SESSION, 'e', 'm1', 0, 'answered', id, 'Answer.', 1, 5)
  const nudge = async () => (drain.nudge(), await tick())

  try {
    // 1. Live work -> async ChatTurns settling -> outbox reply acceptance -> card posts strictly last.
    working = true
    chats.observe(PANE)
    const uid1 = ask('Deploy?')
    await nudge()
    expect(syncs).toEqual([])
    let resolveTurn!: (t: EndedChatTurn) => void
    working = false
    chats.news({
      kind: 'turn-ended',
      sessionId: SESSION,
      outcome: 'success',
      readTurn: () => new Promise<EndedChatTurn>((r) => void (resolveTurn = r)),
      at: 2000
    })
    await nudge()
    expect(syncs).toEqual([])
    replyRow('acct-1', 'd-live')
    await events.drainReplies()
    resolveTurn({ lastAssistantMessage: 'All checks passed.' })
    await tick()
    expect(syncs).toEqual([])
    const head = events.next(1)!
    expect(head.batch.map((e) => e.kind)).toEqual(['reply'])
    events.accepted(head.stamp)
    await tick()
    expect([syncs.map((s) => s.itemUid), store.slackIntentsDirty()]).toEqual([[uid1], []])

    // 2. Refused 400 reply unblocks card and leftover other-account row does not block current account.
    replyRow('acct-other', 'd-other')
    replyRow('acct-1', 'd-refused')
    const uid2 = ask('Ship A?')
    await events.drainReplies()
    await nudge()
    expect(syncs.map((s) => s.itemUid)).toEqual([uid1])
    events.refused(events.next(1)!.stamp, {
      ok: false,
      status: 400,
      error: 'invalid_request',
      retryAfterMs: null
    })
    await tick()
    expect(events.setAsideReplyIds()).toEqual(['d-refused'])
    expect([syncs.map((s) => s.itemUid), store.slackIntentsDirty()]).toEqual([[uid1, uid2], []])

    // 3. Missing structured session host fails closed (retries via backoff instead of posting early).
    setStructuredAgentSessionHost(null)
    const uid3 = ask('Confirm?')
    await nudge()
    expect([syncs.length, timers.filter((t) => !t.canceled).length]).toEqual([2, 1])
    installHost()
    nowMs += 50
    timers.filter((e) => !e.canceled).forEach((t) => ((t.canceled = true), t.run()))
    await tick()
    expect([syncs.map((s) => s.itemUid), store.slackIntentsDirty()]).toEqual([
      [uid1, uid2, uid3],
      []
    ])

    // 4. Failed journal.sent() after cloud acceptance still lets the card post, then retries sent without resending.
    const warn = vi.spyOn(console, 'warn').mockImplementation(noop)
    try {
      failSent = true
      replyRow('acct-1', 'd-sent-fail')
      const uid4 = ask('Retry?')
      await events.drainReplies()
      await nudge()
      expect(syncs.length).toBe(3)
      events.accepted(events.next(1)!.stamp)
      await tick()
      expect([syncs.map((s) => s.itemUid), events.setAsideReplyIds()]).toEqual([
        [uid1, uid2, uid3, uid4],
        ['d-refused', 'd-sent-fail']
      ])
      failSent = false
      await events.drainReplies()
      expect([
        events.next(1),
        events.setAsideReplyIds(),
        hasUnsentJournalConnectorReply(db, SESSION, LINK, undefined, {
          account: 'acct-1',
          excludeDeliveryIds: ['d-refused']
        })
      ]).toEqual([null, ['d-refused'], false])
    } finally {
      warn.mockRestore()
    }
  } finally {
    events.clear()
    drain.dispose()
    store.dispose()
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
