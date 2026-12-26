import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { ConnectorMessageAsker } from '../../../shared/connector-message-asker'
import { JournalWindowNotIndexed } from '../../native-chat/agent-session-journal/operation-window/journal-operation-window-sends'
import SyncDatabase from '../../sqlite/sync-database'
import { readSlackIntentCheckpoint } from './bot-item-slack-intents'
import {
  isSuppressedSlackAskTurn,
  verifyDirectSlackOrigin,
  type BotItemSlackOrigin,
  type DirectSlackOriginCheck
} from './bot-item-slack-origin'
import type { BotItemBotActor, BotItemOwnerActor } from './bot-items-input'
import { BotItemsStore } from './bot-items-store'

const mockHost: { items: AgentJournalRenderItem[]; calls: boolean[] } = { items: [], calls: [] }
vi.mock('../chats/bot-chat-session', () => ({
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
vi.mock('../../orca-profiles/profile-storage-paths', () => ({
  getProfileUserDataPath: () => '/tmp'
}))
vi.mock('../../runtime/hosts/platform-probe/host-descriptor', () => ({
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
        requestIdsOf: () => []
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
})
