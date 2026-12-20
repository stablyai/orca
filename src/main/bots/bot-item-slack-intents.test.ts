import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { botItemEventId } from '../../shared/bots/bot-items'
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { ConnectorMessageAsker } from '../../shared/connector-message-asker'
import { JournalWindowNotIndexed } from '../native-chat/agent-session-journal/journal-operation-window-sends'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import {
  readBotTurnStart,
  shouldSuppressSlackOriginAsk
} from '../runtime/rpc/methods/orchestration/messaging/bot-turn-origin'
import SyncDatabase from '../sqlite/sync-database'
import { BOT_ITEM_QUESTION_ORIGIN_CARD_ENABLED } from './bot-item-question-origin-card'
import { readSlackIntentCheckpoint } from './bot-item-slack-intents'
import {
  canonicalSlackConversationUrl,
  isSuppressedSlackAskTurn,
  parseCanonicalSlackExternalId,
  verifyDirectSlackOrigin,
  type BotItemSlackOrigin,
  type DirectSlackOriginCheck
} from './bot-item-slack-origin'
import type { BotItemBotActor, BotItemOwnerActor } from './bot-items-input'
import { BotItemsStore } from './bot-items-store'
import { BotsDbWorkerClient } from './db-worker/bots-db-worker-client'
import { closeBotsDbStores, handleBotsDbRequest } from './db-worker/bots-db-worker-entry'
import { inProcessWorker } from '../worker-threads/in-process-worker.test-fixture'

const mockHost: { items: AgentJournalRenderItem[]; calls: boolean[] } = { items: [], calls: [] }
vi.mock('./bot-chat-session', () => ({
  requireStructuredHost: async () => ({
    journalReads: async () => ({
      operationWindow: async (a: { indexedOnly?: boolean }) => {
        mockHost.calls.push(Boolean(a.indexedOnly))
        if (a.indexedOnly) {
          throw new JournalWindowNotIndexed()
        }
        return { complete: true, snapshot: { items: mockHost.items, submissions: [] } }
      }
    })
  })
}))
vi.mock('../orca-profiles/profile-storage-paths', () => ({ getProfileUserDataPath: () => '/tmp' }))
vi.mock('../runtime/hosts/platform-probe/host-descriptor', () => ({
  knownHostInstallationId: () => 'host-1',
  loadOrCreateHostInstallationId: async () => 'host-1'
}))

const BOT: BotItemBotActor = { kind: 'bot', botId: 'bot-1', chatId: 'chat-root-1' }
const OTHER_CHAT_BOT: BotItemBotActor = { kind: 'bot', botId: 'bot-1', chatId: 'chat-other' }
const OWNER: BotItemOwnerActor = { kind: 'owner' }

const THREAD_ID = 'T1:C1:1700.1:UBOT1'
const THREAD_URL = 'https://app.slack.com/client/T1/C1/thread/C1-1700.1'
const DM_ID = 'T1:D1:D1:UBOT1'
const DM_URL = 'https://app.slack.com/client/T1/D1'
const DM_THREAD_ID = 'T1:D1:1700.2:UBOT1'
const DM_THREAD_URL = 'https://app.slack.com/client/T1/D1/thread/D1-1700.2'

/** Default test harness uses an explicit matching origin (never null). */
const MATCHING_ORIGIN: BotItemSlackOrigin = {
  accountId: 'acct-1',
  hostId: 'host-1',
  botId: BOT.botId,
  rootChatId: BOT.chatId,
  source: 'slack',
  externalId: THREAD_ID
}

const slackMsg = (asker: Partial<ConnectorMessageAsker> = {}): AgentJournalRenderItem => ({
  itemId: 'msg-1',
  revision: 1,
  sequence: 1,
  observedAt: 100,
  body: {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'Please handle this' }],
    origin: 'connector',
    asker: {
      source: 'slack',
      userId: 'UHUMAN1',
      role: 'owner',
      place: { kind: 'channel', id: 'C1' },
      url: THREAD_URL,
      ...asker
    }
  }
})

const orcaMsg = (text: string, memorySource?: string): AgentJournalRenderItem => ({
  itemId: 'msg-2',
  revision: 1,
  sequence: 2,
  observedAt: 101,
  body: {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text }],
    ...(memorySource ? { memorySource } : {})
  }
})

const directInput = (overrides: Partial<DirectSlackOriginCheck> = {}): DirectSlackOriginCheck => ({
  accountId: 'acct-1',
  hostId: 'host-1',
  botId: BOT.botId,
  rootChatId: BOT.chatId,
  link: { source: 'slack', externalId: THREAD_ID, bot: { kind: 'bot', botId: BOT.botId } },
  turn: {
    rootItemId: 'msg-1',
    actingOnRequestId: null,
    requestIds: [],
    originPlace: { source: 'slack', placeId: 'C1', url: THREAD_URL }
  },
  newestWindow: [slackMsg()],
  ...overrides
})

const expectSingleIntent = (store: BotItemsStore, uid: string, match: Record<string, unknown>) =>
  expect(store.slackIntentsForItem(uid)).toEqual([expect.objectContaining(match)])

describe('bot item Slack origin provenance and transactional intents', () => {
  const dirs: string[] = []
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })))

  const openDb = (options?: { slackIntentsEnabled?: boolean }) => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-slack-intents-'))
    dirs.push(dir)
    const path = join(dir, 'bot-items.sqlite')
    return { path, store: BotItemsStore.open(path, options) }
  }

  const addItem = (
    store: BotItemsStore,
    title = 'Ship PR 6',
    origin: BotItemSlackOrigin | null = MATCHING_ORIGIN
  ) =>
    store.add(
      {
        ownerBotId: BOT.botId,
        chatId: BOT.chatId,
        source: { kind: 'thread', title: '#eng' },
        title,
        status: 'working',
        links: [],
        startedIn: THREAD_URL,
        ...(origin ? { slackOrigin: origin } : {})
      },
      BOT,
      1000
    ).uid

  it('defaults cards off and validates canonical Slack external IDs strictly', () => {
    expect(BOT_ITEM_QUESTION_ORIGIN_CARD_ENABLED).toBe(false)
    expect(canonicalSlackConversationUrl(parseCanonicalSlackExternalId(THREAD_ID)!)).toBe(
      THREAD_URL
    )
    expect(canonicalSlackConversationUrl(parseCanonicalSlackExternalId(DM_ID)!)).toBe(DM_URL)
    expect(canonicalSlackConversationUrl(parseCanonicalSlackExternalId(DM_THREAD_ID)!)).toBe(
      DM_THREAD_URL
    )
    for (const bad of ['T1:D1:garbage:UBOT1', 'T1:C1', 'T1:C1:1700.1', 'T1:C1:1700.1:UBOT1:X']) {
      expect(parseCanonicalSlackExternalId(bad)).toBeNull()
    }
  })

  it('verifies direct human Slack creation categories and rejects every non-direct category', () => {
    expect(verifyDirectSlackOrigin(directInput())).toEqual(MATCHING_ORIGIN)
    for (const [extId, url] of [
      [DM_ID, DM_URL],
      [DM_THREAD_ID, DM_THREAD_URL]
    ] as const) {
      expect(
        verifyDirectSlackOrigin(
          directInput({
            link: { source: 'slack', externalId: extId, bot: { kind: 'bot', botId: BOT.botId } },
            turn: { ...directInput().turn, originPlace: { source: 'slack', placeId: 'D1', url } },
            newestWindow: [slackMsg({ place: { kind: 'direct_message', id: 'D1' }, url })]
          })
        )
      ).toEqual({ ...MATCHING_ORIGIN, externalId: extId })
    }

    const base = directInput()
    const rejected: Partial<DirectSlackOriginCheck>[] = [
      { turn: { ...base.turn, typedByOwner: true } },
      { turn: { ...base.turn, typedByAnother: true } },
      { turn: { ...base.turn, automationRun: true } },
      { newestWindow: [] },
      { turn: { ...base.turn, readBack: true } },
      { turn: { ...base.turn, actingOnRequestId: 'req-1', requestIds: ['req-1'] } },
      { link: { source: 'slack', externalId: THREAD_ID, bot: { kind: 'bot', botId: 'bot-2' } } },
      { link: { source: 'slack', externalId: DM_ID, bot: { kind: 'bot-chat', botId: BOT.botId } } },
      {
        link: {
          source: 'slack',
          externalId: THREAD_ID,
          bot: { kind: 'bot', botId: BOT.botId },
          muted: true
        }
      },
      { newestWindow: [slackMsg({ via: { userId: 'UBOT2', name: 'OtherBot' } })] },
      { newestWindow: [slackMsg({ app: true })] },
      { newestWindow: [slackMsg(), orcaMsg('Private note')] },
      { newestWindow: [slackMsg({ url: undefined })] },
      { newestWindow: [slackMsg({ url: 'https://acme.slack.com/archives/C1/p17001' })] }
    ]
    for (const override of rejected) {
      expect(verifyDirectSlackOrigin(directInput(override))).toBeNull()
    }
  })

  it('allows async worker continuation while suppressing private, automated, or foreign asks', () => {
    const base = directInput()
    const check = (turn: DirectSlackOriginCheck['turn'], newestWindow: AgentJournalRenderItem[]) =>
      isSuppressedSlackAskTurn({
        origin: MATCHING_ORIGIN,
        turn,
        newestWindow,
        isBotRequest: () => false
      })
    expect(check({ rootItemId: null, actingOnRequestId: null, requestIds: [] }, [])).toBe(false)
    expect(check(base.turn, [slackMsg()])).toBe(false)
    expect(check({ ...base.turn, typedByOwner: true }, [orcaMsg('Private')])).toBe(true)
    expect(check({ ...base.turn, automationRun: true }, [])).toBe(true)
    const foreignUrl = 'https://app.slack.com/client/T1/C2/thread/C2-9.1'
    expect(
      check({ ...base.turn, originPlace: { source: 'slack', placeId: 'C2', url: foreignUrl } }, [
        slackMsg({ place: { kind: 'channel', id: 'C2' }, url: foreignUrl })
      ])
    ).toBe(true)
  })

  it('creates zero intents for null/missing origin or legacy URL-only items and stays off when disabled', () => {
    const { store: offStore } = openDb({ slackIntentsEnabled: false })
    const uidOff = addItem(offStore)
    expect(offStore.itemSlackOrigin(uidOff)).toEqual(MATCHING_ORIGIN)
    offStore.set(uidOff, { status: 'needs_you', comment: 'Should we deploy?' }, BOT, 2000)
    expect(offStore.slackIntentsDirty()).toEqual([])
    offStore.dispose()

    const { store } = openDb({ slackIntentsEnabled: true })
    const legacyUid = addItem(store, 'Legacy URL-only', null)
    expect(store.itemSlackOrigin(legacyUid)).toBeNull()
    expect(store.reportFact(legacyUid)?.startedIn).toBe(THREAD_URL)
    store.set(legacyUid, { status: 'needs_you', comment: 'Any thoughts?' }, BOT, 2000)
    expect(store.slackIntentsDirty()).toEqual([])
    store.dispose()
  })

  it('coalesces re-asks in one cycle, suppresses bare moves, and keeps pending terminals ahead of later cycles across restarts', () => {
    const { path, store } = openDb({ slackIntentsEnabled: true })
    const uid = addItem(store)

    store.set(uid, { status: 'needs_you' }, BOT, 2000)
    expect(store.slackIntentsForItem(uid)).toEqual([])

    store.set(uid, { status: 'needs_you', comment: 'Ship today?' }, BOT, 2100)
    const cycle1 = store.get(uid)!.questionEvent!
    expect(store.slackIntentsForItem(uid)).toEqual([
      {
        itemUid: uid,
        cycle: cycle1,
        ...MATCHING_ORIGIN,
        state: 'open',
        desiredEvent: cycle1,
        revision: 1,
        terminalReason: null,
        ackedRevision: 0,
        updatedAt: 2100
      }
    ])

    store.set(
      uid,
      {
        status: 'needs_you',
        ask: { questions: [{ prompt: 'Env?', options: [{ label: 'Staging' }, { label: 'Prod' }] }] }
      },
      BOT,
      2200
    )
    const ask2 = store.get(uid)!.questionEvent!
    expectSingleIntent(store, uid, {
      cycle: cycle1,
      state: 'open',
      desiredEvent: ask2,
      revision: 2
    })
    expect(store.ackSlackIntent(uid, cycle1, 1)).toBe(false)
    expect(store.ackSlackIntent(uid, cycle1, 2)).toBe(true)
    expect(store.slackIntentsDirty()).toEqual([])

    store.ownerComment(uid, 'Staging', OWNER, [], 2300)
    store.set(uid, { status: 'needs_you', comment: 'Need rollback plan?' }, BOT, 2400)
    const cycle2 = store.get(uid)!.questionEvent!
    store.dispose()

    const reopened = BotItemsStore.open(path, { slackIntentsEnabled: true })
    expect(reopened.slackIntentsDirty()).toEqual([
      expect.objectContaining({
        itemUid: uid,
        cycle: cycle1,
        state: 'terminal',
        terminalReason: 'answered',
        revision: 3
      }),
      expect.objectContaining({
        itemUid: uid,
        cycle: cycle2,
        state: 'open',
        desiredEvent: cycle2,
        revision: 1
      })
    ])
    reopened.dispose()
  })

  it('marks partial Orca answers continue_in_orca, keeps plain comments open, and preserves waiting structured asks', () => {
    const { store } = openDb({ slackIntentsEnabled: true })
    const uid = addItem(store)
    store.set(
      uid,
      {
        status: 'needs_you',
        ask: {
          questions: [
            { prompt: 'Env?', options: [{ label: 'Staging' }, { label: 'Prod' }] },
            { prompt: 'Notify?', options: [{ label: 'Yes' }, { label: 'No' }] }
          ]
        }
      },
      BOT,
      2000
    )
    const askEvent = store.get(uid)!.questionEvent!
    store.ownerComment(uid, 'Looking into this', OWNER, [], 2100, undefined, undefined, true)
    store.set(uid, { status: 'needs_you', comment: 'Still waiting on both' }, BOT, 2200)
    expectSingleIntent(store, uid, {
      cycle: askEvent,
      state: 'open',
      desiredEvent: askEvent,
      revision: 1
    })
    store.ownerComment(uid, 'Env? → Staging', OWNER, [], 2300)
    expectSingleIntent(store, uid, {
      cycle: askEvent,
      state: 'terminal',
      terminalReason: 'continue_in_orca',
      revision: 2
    })
    store.dispose()
  })

  it('retires intents on suppression, other-chat asks, reassign, worker pickup, bulk status, forgetBot, and rolls back on failure', () => {
    const { store } = openDb({ slackIntentsEnabled: true })

    const uidSuppressed = addItem(store, 'Suppressed')
    store.set(uidSuppressed, { status: 'needs_you', comment: 'First ask' }, BOT, 2000)
    store.set(
      uidSuppressed,
      { status: 'needs_you', comment: 'Private', suppressSlackOriginCard: true },
      BOT,
      2100
    )
    expectSingleIntent(store, uidSuppressed, {
      state: 'terminal',
      terminalReason: 'moved_on',
      revision: 2
    })

    const uidOther = addItem(store, 'Other chat')
    store.set(uidOther, { status: 'needs_you', comment: 'Root ask' }, BOT, 2000)
    store.set(uidOther, { status: 'needs_you', comment: 'From home' }, OTHER_CHAT_BOT, 2100)
    expectSingleIntent(store, uidOther, {
      state: 'terminal',
      terminalReason: 'moved_on',
      revision: 2
    })

    const structuredAsk = {
      questions: [{ prompt: 'Ship today?', options: [{ label: 'Yes' }, { label: 'No' }] }]
    }
    const uidSameAsk = addItem(store, 'Same structured ask')
    store.set(uidSameAsk, { status: 'needs_you', ask: structuredAsk }, BOT, 2000)
    // Identical repost with the same delivery flags is a no-op and keeps the open card untouched.
    expect(
      store.set(uidSameAsk, { status: 'needs_you', ask: structuredAsk }, BOT, 2050)
    ).toMatchObject({ unchanged: true, askAlreadyOpen: true })
    expectSingleIntent(store, uidSameAsk, { state: 'open', revision: 1 })
    // Flipping suppressSlackOriginCard to true replaces the ask and retires the open Slack card.
    store.set(
      uidSameAsk,
      { status: 'needs_you', ask: structuredAsk, suppressSlackOriginCard: true },
      BOT,
      2100
    )
    expectSingleIntent(store, uidSameAsk, {
      state: 'terminal',
      terminalReason: 'moved_on',
      revision: 2
    })
    // Flipping suppressSlackOriginCard back to false opens a new Slack card intent.
    store.set(uidSameAsk, { status: 'needs_you', ask: structuredAsk }, BOT, 2200)
    expect(store.slackIntentsForItem(uidSameAsk)).toMatchObject([
      { state: 'terminal', terminalReason: 'moved_on', revision: 2 },
      { state: 'open', revision: 1 }
    ])
    // Reposting the identical ask from another chat retires the open Slack card.
    store.set(uidSameAsk, { status: 'needs_you', ask: structuredAsk }, OTHER_CHAT_BOT, 2300)
    expect(store.slackIntentsForItem(uidSameAsk)).toMatchObject([
      { state: 'terminal', terminalReason: 'moved_on', revision: 2 },
      { state: 'terminal', terminalReason: 'moved_on', revision: 2 }
    ])

    const uidReassign = addItem(store, 'Reassign')
    store.set(uidReassign, { status: 'needs_you', comment: 'Question?' }, BOT, 2000)
    store.reassign(uidReassign, { kind: 'owner' }, OWNER, {}, 2100)
    expectSingleIntent(store, uidReassign, {
      state: 'terminal',
      terminalReason: 'moved_on',
      revision: 2
    })

    const uidWorker = addItem(store, 'Worker pickup')
    store.set(uidWorker, { status: 'needs_you', comment: 'Waiting on check' }, BOT, 2000)
    store.linkStartedWorker(uidWorker, 'dispatch-1', { botId: BOT.botId, chatId: BOT.chatId }, 2100)
    expectSingleIntent(store, uidWorker, {
      state: 'terminal',
      terminalReason: 'moved_on',
      revision: 2
    })

    const [uidBulk1, uidBulk2] = [addItem(store, 'Bulk 1'), addItem(store, 'Bulk 2')]
    store.set(uidBulk1, { status: 'needs_you', comment: 'Q1?' }, BOT, 2000)
    store.set(uidBulk2, { status: 'needs_you', comment: 'Q2?' }, BOT, 2000)
    store.ownerStatus({ uids: [uidBulk1, uidBulk2], to: 'done' }, OWNER, 2100)
    expectSingleIntent(store, uidBulk1, { state: 'terminal', terminalReason: 'done', revision: 2 })
    expectSingleIntent(store, uidBulk2, { state: 'terminal', terminalReason: 'done', revision: 2 })

    const uidRollback = addItem(store, 'Rollback')
    expect(() =>
      store.set(uidRollback, { expectedVersion: 99, status: 'needs_you', comment: 'No' }, BOT, 2000)
    ).toThrow()
    expect(store.slackIntentsForItem(uidRollback)).toEqual([])

    const uidForget = addItem(store, 'Forget bot')
    store.set(uidForget, { status: 'needs_you', comment: 'Still open' }, BOT, 2000)
    store.forgetBot(BOT.botId, 2500)
    expectSingleIntent(store, uidForget, {
      state: 'terminal',
      terminalReason: 'canceled',
      revision: 2
    })
    store.dispose()
  })

  it('reconciles downgraded-build writes after the checkpoint and associates reopening prose actions', () => {
    const { path, store } = openDb({ slackIntentsEnabled: true })
    const uid1 = addItem(store, 'Downgraded close')
    const uid2 = addItem(store, 'Downgraded reopen prose')
    store.set(uid1, { status: 'needs_you', comment: 'Wait on this?' }, BOT, 2000)
    store.close(uid2, 'done', 'Finished earlier', BOT, undefined, 2050)
    store.dispose()

    const raw = new SyncDatabase(path)
    expect(readSlackIntentCheckpoint(raw)).toBeGreaterThan(0)
    const addEv = (
      uid: string,
      kind: string,
      actor: unknown,
      data: unknown,
      action: number,
      at: number
    ) => {
      const id = Number(
        raw
          .prepare(
            'INSERT INTO item_events (item_uid, kind, actor, data, mail, action, created_at) VALUES (?, ?, ?, ?, NULL, ?, ?)'
          )
          .run(uid, kind, JSON.stringify(actor), JSON.stringify(data), action, at).lastInsertRowid
      )
      if (action === 0) {
        raw.prepare('UPDATE item_events SET action = ? WHERE id = ?').run(id, id)
      }
      return id
    }
    raw
      .prepare(
        "UPDATE items SET status = 'done', question_event = NULL, version = version + 1 WHERE uid = ?"
      )
      .run(uid1)
    addEv(uid1, 'status', OWNER, { from: 'needs_you', to: 'done' }, 0, 3000)
    const reopenStatusEv = addEv(uid2, 'status', BOT, { from: 'done', to: 'needs_you' }, 0, 3100)
    const reopenCommentEv = addEv(
      uid2,
      'commented',
      BOT,
      { text: 'Reopened: confirm rollout?' },
      reopenStatusEv,
      3100
    )
    raw
      .prepare(
        "UPDATE items SET status = 'needs_you', question_event = ?, version = version + 1 WHERE uid = ?"
      )
      .run(reopenCommentEv, uid2)
    raw.close()

    const recovered = BotItemsStore.open(path, { slackIntentsEnabled: true })
    expect(recovered.reconcileSlackIntents(3200).reconciledEvents).toBe(3)
    expectSingleIntent(recovered, uid1, { state: 'terminal', terminalReason: 'done', revision: 2 })
    expectSingleIntent(recovered, uid2, {
      cycle: reopenCommentEv,
      state: 'open',
      desiredEvent: reopenCommentEv,
      revision: 1
    })
    recovered.dispose()
  })

  it('replays multi-action downgraded answer + later ask with answered (not continue_in_orca) and tolerates additive columns', () => {
    const { path, store } = openDb({ slackIntentsEnabled: true })
    const uid = addItem(store, 'Multi-action replay')
    store.set(
      uid,
      {
        status: 'needs_you',
        ask: { questions: [{ prompt: 'Env?', options: [{ label: 'Staging' }, { label: 'Prod' }] }] }
      },
      BOT,
      2000
    )
    const ask1 = store.get(uid)!.questionEvent!
    store.dispose()

    const raw = new SyncDatabase(path)
    // Simulate additive newer column on item_slack_intents and downgraded multi-action writes.
    raw.exec('ALTER TABLE item_slack_intents ADD COLUMN future_note TEXT')
    const addEv = (kind: string, actor: unknown, data: unknown, action: number, at: number) => {
      const id = Number(
        raw
          .prepare(
            'INSERT INTO item_events (item_uid, kind, actor, data, mail, action, created_at) VALUES (?, ?, ?, ?, NULL, ?, ?)'
          )
          .run(uid, kind, JSON.stringify(actor), JSON.stringify(data), action, at).lastInsertRowid
      )
      if (action === 0) {
        raw.prepare('UPDATE item_events SET action = ? WHERE id = ?').run(id, id)
      }
      return id
    }
    const ansEv = addEv(
      'commented',
      OWNER,
      { text: 'Staging', answers: botItemEventId(ask1) },
      0,
      3000
    )
    addEv('status', OWNER, { from: 'needs_you', to: 'working', cause: 'answer' }, ansEv, 3000)
    const ask2 = addEv(
      'commented',
      BOT,
      {
        text: 'Region?\n- US\n- EU',
        ask: { questions: [{ prompt: 'Region?', options: [{ label: 'US' }, { label: 'EU' }] }] }
      },
      0,
      3100
    )
    addEv('status', BOT, { from: 'working', to: 'needs_you' }, ask2, 3100)
    raw
      .prepare(
        "UPDATE items SET status = 'needs_you', question_event = ?, version = version + 1 WHERE uid = ?"
      )
      .run(ask2, uid)
    raw.close()

    const recovered = BotItemsStore.open(path, { slackIntentsEnabled: true })
    recovered.reconcileSlackIntents(3200)
    expect(recovered.slackIntentsForItem(uid)).toEqual([
      expect.objectContaining({
        cycle: ask1,
        state: 'terminal',
        terminalReason: 'answered',
        revision: 2
      }),
      expect.objectContaining({ cycle: ask2, state: 'open', desiredEvent: ask2, revision: 1 })
    ])
    // Item writes still succeed with an additive newer column on item_slack_intents.
    recovered.comment(uid, 'Still writable', BOT, [], 3300)
    recovered.dispose()

    // Guard: open-intent queries use idx_item_slack_intents_open (no full table scan over terminal rows).
    const planDb = new SyncDatabase(path)
    planDb.exec('DELETE FROM sqlite_stat1; ANALYZE sqlite_schema')
    const openPlan = planDb
      .prepare(
        "EXPLAIN QUERY PLAN SELECT * FROM item_slack_intents WHERE item_uid != '' AND state = 'open'"
      )
      .all()
      .map((r) => String(r.detail))
      .join(' ')
    expect(openPlan).toContain('idx_item_slack_intents_open')
    planDb.close()
  })

  it('recovers multi-turn Slack DM origin and channel re-ask when indexedOnly throws, while failing closed for non-direct turns', async () => {
    const turnRow = (id: string, sequence: number): AgentJournalRenderItem => ({
      itemId: id,
      revision: 1,
      sequence,
      observedAt: sequence * 10,
      body: { kind: 'turn', turnId: id, state: 'completed', outcome: 'success' }
    })
    const mkMsg = (id: string, sequence: number, asker: Partial<ConnectorMessageAsker>) => ({
      ...slackMsg(asker),
      itemId: id,
      sequence
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test stubs for bot-turn-origin.
    const db = {
      getBotConversationActsFor: () => undefined,
      getBotRequest: () => undefined
    } as unknown as OrchestrationDb
    const rt = (link: DirectSlackOriginCheck['link']) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test stubs for bot-turn-origin.
      ({
        getExternalConversationSeam: () => ({
          linkForSession: () => link,
          replyTarget: () => null
        }),
        getConnectorCloud: () => ({ signedInAccount: () => 'acct-1' })
      }) as unknown as OrcaRuntimeService
    const mkLink = (externalId: string) => ({
      source: 'slack' as const,
      externalId,
      bot: { kind: 'bot' as const, botId: BOT.botId }
    })
    const start = (link: DirectSlackOriginCheck['link']) =>
      readBotTurnStart(rt(link), db, BOT.chatId, BOT.chatId, BOT.botId)
    const suppress = (link: DirectSlackOriginCheck['link']) =>
      shouldSuppressSlackOriginAsk(rt(link), db, BOT.chatId, BOT.chatId, MATCHING_ORIGIN)

    const { store } = openDb({ slackIntentsEnabled: true })

    // 1. Multi-turn DM (T:D:D:U): turn 2+ recovers slackOrigin and opens an intent.
    mockHost.calls = []
    const dm = { place: { kind: 'direct_message' as const, id: 'D1' }, url: DM_URL }
    mockHost.items = [mkMsg('m1', 1, dm), turnRow('t1', 2), mkMsg('m2', 3, dm), turnRow('t2', 4)]
    const dmStart = await start(mkLink(DM_ID))
    expect(mockHost.calls).toEqual([true, false])
    expect(dmStart.slackOrigin).toEqual({ ...MATCHING_ORIGIN, externalId: DM_ID })
    const dmUid = addItem(store, 'DM turn 2', dmStart.slackOrigin)
    store.set(dmUid, { status: 'needs_you', comment: 'Need DM approval' }, BOT, 2000)
    expectSingleIntent(store, dmUid, { externalId: DM_ID, state: 'open', revision: 1 })

    // 2. Multi-turn channel thread (T:C:ts:U) re-ask on turn 2+: not suppressed, edits open intent in place.
    const chLink = mkLink(THREAD_ID)
    const chUid = addItem(store, 'Thread re-ask', MATCHING_ORIGIN)
    store.set(chUid, { status: 'needs_you', comment: 'First question?' }, BOT, 2100)
    const cycle1 = store.get(chUid)!.questionEvent!
    mockHost.calls = []
    mockHost.items = [mkMsg('c1', 1, {}), turnRow('ct1', 2), mkMsg('c2', 3, {}), turnRow('ct2', 4)]
    expect(await suppress(chLink)).toBe(false)
    expect(mockHost.calls).toEqual([true, false])
    store.set(chUid, { status: 'needs_you', comment: 'Updated question?' }, BOT, 2200)
    expectSingleIntent(store, chUid, { cycle: cycle1, state: 'open', revision: 2 })

    // 3. Home chat stays indexedOnly; automation & foreign thread fail closed.
    await expect(start(null)).rejects.toThrow('journal window needs the whole conversation')
    mockHost.items = [orcaMsg('Run', 'Scheduled check'), turnRow('at1', 2)]
    expect([(await start(chLink)).slackOrigin, await suppress(chLink)]).toEqual([null, true])
    const fUrl = 'https://app.slack.com/client/T1/C2/thread/C2-9.1'
    mockHost.items = [
      mkMsg('f1', 1, { place: { kind: 'channel', id: 'C2' }, url: fUrl }),
      turnRow('ft1', 2)
    ]
    expect([(await start(chLink)).slackOrigin, await suppress(chLink)]).toEqual([null, true])
    store.dispose()
  })

  it('creates zero intents by default, updates live in the DB worker without retroactive spam, and retires open intents on disable', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-slack-intents-worker-'))
    dirs.push(dir)
    const dbPath = join(dir, 'bot-items.sqlite')
    let enabled = false
    const client = new BotsDbWorkerClient(
      inProcessWorker(handleBotsDbRequest).factory,
      undefined,
      () => enabled
    )
    const remote = client.items(dbPath)
    try {
      // Default OFF: asking an item creates zero intents.
      const earlierUid = (
        await remote.add(
          {
            ownerBotId: BOT.botId,
            chatId: BOT.chatId,
            source: { kind: 'thread', title: '#eng' },
            title: 'Asked while off',
            status: 'working',
            links: [],
            startedIn: THREAD_URL,
            slackOrigin: MATCHING_ORIGIN
          },
          BOT,
          1000
        )
      ).uid
      await remote.set(earlierUid, { status: 'needs_you', comment: 'Earlier ask?' }, BOT, 1100)
      expect(await remote.slackIntentsDirty()).toEqual([])

      // Toggle OFF -> ON: updates live in DB worker; earlier open item is NOT retroactively spammed, new ask creates intent.
      enabled = true
      const liveUid = (
        await remote.add(
          {
            ownerBotId: BOT.botId,
            chatId: BOT.chatId,
            source: { kind: 'thread', title: '#eng' },
            title: 'Asked while on',
            status: 'working',
            links: [],
            startedIn: THREAD_URL,
            slackOrigin: MATCHING_ORIGIN
          },
          BOT,
          1200
        )
      ).uid
      await remote.set(liveUid, { status: 'needs_you', comment: 'Live ask?' }, BOT, 1300)
      expect(await remote.slackIntentsForItem(earlierUid)).toEqual([])
      expect(await remote.slackIntentsForItem(liveUid)).toEqual([
        expect.objectContaining({ itemUid: liveUid, state: 'open', revision: 1 })
      ])

      // Toggle ON -> OFF: stops new intents live and retires open intents for this host with continue_in_orca.
      enabled = false
      const retired = await remote.retireSlackIntents(
        { hostId: MATCHING_ORIGIN.hostId, all: true },
        'continue_in_orca',
        1400
      )
      expect(retired).toBe(1)
      expect(await remote.slackIntentsForItem(liveUid)).toEqual([
        expect.objectContaining({
          itemUid: liveUid,
          state: 'terminal',
          terminalReason: 'continue_in_orca',
          revision: 2
        })
      ])

      const afterOffUid = (
        await remote.add(
          {
            ownerBotId: BOT.botId,
            chatId: BOT.chatId,
            source: { kind: 'thread', title: '#eng' },
            title: 'Asked after turning off',
            status: 'working',
            links: [],
            startedIn: THREAD_URL,
            slackOrigin: MATCHING_ORIGIN
          },
          BOT,
          1500
        )
      ).uid
      await remote.set(
        afterOffUid,
        { status: 'needs_you', comment: 'Should not create?' },
        BOT,
        1600
      )
      expect(await remote.slackIntentsForItem(afterOffUid)).toEqual([])
    } finally {
      client.dispose()
      closeBotsDbStores()
    }
  })
})
