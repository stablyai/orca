import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { OWNER_ACTS_FOR } from '#shared/bots/access/bot-acts-for'
import { BOT_ITEM_MAIL_SENDER } from '#shared/bots/items/bot-item-mail-sender'
import { BotSchema } from '#shared/bot-types'
import {
  botSystemWakeThrottleMs,
  botWaitingCheckBackThrottleMs
} from '#shared/bots/settings/bot-system-wake-policy'
import { readUnsettledDispatchChains } from '../../runtime/orchestration/db/dispatch-context/unsettled-dispatch-chains-read'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { orchestrationReader } from '../../runtime/orchestration/db/reader-worker/orchestration-reader-client'
import { StructuredMailBurstWait } from '../../runtime/orchestration/mailbox/structured-mail/structured-mail-coalesce'
import { botContextSizeHint, extractContextTokens } from '../turns/bot-context-size-hint'
import { createBotTurnContext } from '../turns/bot-turn-context'
import {
  type BotPersonTurnsState,
  botUnansweredQuestionNote
} from '../turns/bot-unanswered-question-note'
import { localBotHomeFilesystem } from '../workspaces/bot-home'
import type { BotIdleDigestState } from './bot-idle-items-digest'
import { botIdleItemsNote } from './bot-idle-items-note'
import {
  formatFreshContextSystemWakePrompt,
  sendRoutineItemWakeInFreshContext,
  shouldRouteItemWakeToFreshContext,
  wasFreshItemWakeSent
} from './bot-item-fresh-wake'
import type { BotItemBotActor, BotItemOwnerActor } from './bot-items-input'
import type { BotItemRecord } from './bot-items-schema'
import { BotItemsStore } from './bot-items-store'
import {
  BOT_ITEM_WAITING_CHECK_BACK_MS,
  BOT_ITEM_WAITING_CHECK_BACK_WHY,
  BotItemWaitingCheckBacks
} from './bot-item-waiting-check-back'
import { readStoppedItem } from './bot-stopped-item'

const HOUR_MS = 60 * 60 * 1000
const T0 = 1_800_000_000_000
const BOT_A = 'bot-alpha'
const BOT_B = 'bot-beta'
const CHAT_A = '11111111-1111-4111-8111-111111111111'
const CHAT_B = '22222222-2222-4222-8222-222222222222'
const OWNER: BotItemOwnerActor = { kind: 'owner' }

const botActor = (botId: string, chatId: string): BotItemBotActor => ({
  kind: 'bot',
  botId,
  chatId
})

let dir = ''
let db: OrchestrationDb
let items: BotItemsStore

function makeRuntime() {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: readStoppedItem accesses only these runtime fields
  return {
    parts: {
      orchestration: { getOrchestrationDb: () => db },
      commands: { automations: { list: () => [] } },
      bots: {
        botItems: {
          store: () => ({
            chatsWithWork: async (...args: Parameters<BotItemsStore['chatsWithWork']>) =>
              items.chatsWithWork(...args),
            stopped: async (query: Parameters<BotItemsStore['stopped']>[0]) => items.stopped(query)
          }),
          views: async (records: BotItemRecord[]) =>
            records.map((record) => ({
              ...record,
              links: items.links(record.uid).map(({ kind, ref }) => ({
                kind,
                ref,
                state: 'completed',
                active: false
              })),
              wait: null,
              chat: { id: record.chatId }
            }))
        }
      }
    }
  } as never
}

function addItem(
  botId: string,
  chatId: string,
  title: string,
  status: 'working' | 'waiting' | 'needs_you' | 'planned',
  at: number
): string {
  const actor = botActor(botId, chatId)
  const { uid } = items.add(
    {
      ownerBotId: botId,
      chatId,
      source: { kind: 'home', title: 'Home Chat' },
      actsForAccounts: null,
      title,
      status: 'working',
      links: []
    },
    actor,
    at
  )
  if (status === 'waiting') {
    items.set(uid, { status: 'waiting', note: 'external review' }, actor, at)
  } else if (status === 'needs_you') {
    items.set(uid, { status: 'needs_you', comment: 'Need confirmation' }, actor, at)
  } else if (status === 'planned') {
    items.set(uid, { status: 'planned' }, actor, at)
  }
  return uid
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-system-wake-throttle-'))
  writeFileSync(join(dir, 'SOUL.md'), '# Bot\nOriginal soul.\n')
  writeFileSync(join(dir, 'MEMORY.md'), '- 2027-01-01 Initial fact\n')
  mkdirSync(join(dir, 'memory'), { recursive: true })
  writeFileSync(join(dir, 'memory', 'release.md'), '- 2027-01-01 Release on Tuesdays\n')
  db = new OrchestrationDb(':memory:')
  vi.spyOn(orchestrationReader(), 'read').mockImplementation(async (connection) =>
    readUnsettledDispatchChains(connection, 100)
  )
  db.botConversationActsFor.recordBotConversationActsFor(CHAT_A, {
    actsFor: [...OWNER_ACTS_FOR]
  })
  db.botConversationActsFor.recordBotConversationActsFor(CHAT_B, {
    actsFor: [...OWNER_ACTS_FOR]
  })
  items = BotItemsStore.open(':memory:')
})

afterEach(() => {
  vi.restoreAllMocks()
  items.dispose()
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

describe('stale-item digest batching, status/recency filtering, and throttle cooldown', () => {
  it('combines multiple stale In progress items into ONE digest per bot/chat and isolates distinct bots', async () => {
    const staleAt = T0 - 5 * HOUR_MS
    addItem(BOT_A, CHAT_A, 'Deploy API v2', 'working', staleAt)
    addItem(BOT_A, CHAT_A, 'Audit billing webhooks', 'working', staleAt + 60_000)
    addItem(BOT_A, CHAT_A, 'Rotate staging keys', 'working', staleAt + 120_000)
    addItem(BOT_B, CHAT_B, 'Sync partner docs', 'working', staleAt)

    const readA = readStoppedItem(
      makeRuntime(),
      {
        botId: BOT_A,
        sessionId: CHAT_A,
        access: { kind: 'people', accounts: null },
        agent: undefined,
        from: undefined,
        now: () => T0
      },
      () => (chatId) => chatId
    )
    const readB = readStoppedItem(
      makeRuntime(),
      {
        botId: BOT_B,
        sessionId: CHAT_B,
        access: { kind: 'people', accounts: null },
        agent: undefined,
        from: undefined,
        now: () => T0
      },
      () => (chatId) => chatId
    )

    const memo = new Map<string, BotIdleDigestState>()
    const digestA = await botIdleItemsNote(memo, CHAT_A, null, readA, { now: T0 })
    expect(digestA?.text).toBe(
      '[Orca: 3 items are In progress with no live worker or wake-up linked (oldest first):\n' +
        '- Item 1 "Deploy API v2"\n' +
        '- Item 2 "Audit billing webhooks"\n' +
        '- Item 3 "Rotate staging keys"]'
    )
    digestA?.given()

    // Separate bot/chat receives its own scoped single-item nudge.
    const digestB = await botIdleItemsNote(memo, CHAT_B, null, readB, { now: T0 })
    expect(digestB?.text).toBe(
      '[Orca: Item 4 "Sync partner docs" is In progress with no live worker or wake-up linked.]'
    )
  })

  it('excludes Waiting, Needs you, Planned, Done/Canceled, and recently touched items', async () => {
    const oldAt = T0 - 6 * HOUR_MS
    const recentAt = T0 - 1 * HOUR_MS
    addItem(BOT_A, CHAT_A, 'Already waiting', 'waiting', oldAt)
    addItem(BOT_A, CHAT_A, 'Needs owner decision', 'needs_you', oldAt)
    addItem(BOT_A, CHAT_A, 'Backlog item', 'planned', oldAt)
    const closedUid = addItem(BOT_A, CHAT_A, 'Finished task', 'working', oldAt)
    items.close(closedUid, 'done', undefined, botActor(BOT_A, CHAT_A), undefined, oldAt + 1_000)
    addItem(BOT_A, CHAT_A, 'Recently active task', 'working', recentAt)

    const read = readStoppedItem(
      makeRuntime(),
      {
        botId: BOT_A,
        sessionId: CHAT_A,
        access: { kind: 'people', accounts: null },
        agent: undefined,
        from: undefined,
        now: () => T0
      },
      () => (chatId) => chatId
    )
    expect(await botIdleItemsNote(new Map(), CHAT_A, null, read, { now: T0 })).toBeNull()
  })

  it('enforces throttle cooldown across turns and restarts, then fires ONE digest again once cooldown elapses', async () => {
    let clock = T0
    const staleAt = T0 - 5 * HOUR_MS
    const uid1 = addItem(BOT_A, CHAT_A, 'Stale task 1', 'working', staleAt)
    addItem(BOT_A, CHAT_A, 'Stale task 2', 'working', staleAt + 60_000)

    const read = readStoppedItem(
      makeRuntime(),
      {
        botId: BOT_A,
        sessionId: CHAT_A,
        access: { kind: 'people', accounts: null },
        agent: undefined,
        from: undefined,
        now: () => clock
      },
      () => (chatId) => chatId
    )

    const memo = new Map<string, BotIdleDigestState>()
    const first = await botIdleItemsNote(memo, CHAT_A, null, read, { now: clock })
    expect(first?.text).toContain('2 items are In progress')
    first?.given()
    const persistedKey = first?.idleKey

    // Inside cooldown window (in-memory AND after simulated restart with empty Map): ZERO wake-ups.
    clock = T0 + 2 * HOUR_MS
    expect(await botIdleItemsNote(memo, CHAT_A, persistedKey, read, { now: clock })).toBeNull()
    expect(await botIdleItemsNote(new Map(), CHAT_A, persistedKey, read, { now: clock })).toBeNull()

    // Touch task 1 at T0 + 3h so it becomes recent; at T0 + 4h only task 2 remains stale!
    items.comment(uid1, 'Making progress', botActor(BOT_A, CHAT_A), [], T0 + 3 * HOUR_MS)
    clock = T0 + 4 * HOUR_MS
    const afterCooldown = await botIdleItemsNote(new Map(), CHAT_A, persistedKey, read, {
      now: clock
    })
    expect(afterCooldown?.text).toBe(
      '[Orca: Item 2 "Stale task 2" is In progress with no live worker or wake-up linked.]'
    )

    // Withdrawn turn (`unsay`) restores prior persisted key cleanly.
    expect(afterCooldown?.unsay?.()).toEqual({ idleItems: persistedKey })

    // `never` (`cooldownMs: null`) disables nudges completely.
    expect(
      await botIdleItemsNote(new Map(), CHAT_A, null, read, { now: clock, cooldownMs: null })
    ).toBeNull()
  })

  it('preserves newer cooldown state when a slow read finishes empty after a newer digest ran', async () => {
    const memo = new Map<string, BotIdleDigestState>()
    const slowRead = Promise.withResolvers<{
      items: readonly {
        stop: number
        number: number
        title: string
        status: 'working'
        touchedAt: number
      }[]
      again: readonly number[]
    }>()
    const item = {
      stop: 1,
      number: 1,
      title: '"Stale task"',
      status: 'working' as const,
      touchedAt: T0
    }

    // Turn 1 starts a slow read with no prior cooldown.
    const turn1 = botIdleItemsNote(memo, CHAT_A, undefined, () => slowRead.promise, {
      now: T0 + 5 * HOUR_MS,
      cooldownMs: 4 * HOUR_MS
    })

    // Turn 2 completes first, delivers a digest at T1, and records the newer receipt.
    const t1 = T0 + 5 * HOUR_MS + 1_000
    const turn2 = await botIdleItemsNote(
      memo,
      CHAT_A,
      undefined,
      async () => ({ items: [item], again: [] }),
      { now: t1, cooldownMs: 4 * HOUR_MS }
    )
    expect(turn2?.text).toContain('Stale task')
    turn2?.given()

    // Now the stale Turn 1 read resolves empty — it MUST NOT overwrite Turn 2's cooldown.
    slowRead.resolve({ items: [], again: [] })
    await turn1

    // Turn 3 inside Turn 2's 4h cooldown window must NOT emit a duplicate digest.
    const turn3 = await botIdleItemsNote(
      memo,
      CHAT_A,
      turn2?.idleKey,
      async () => ({ items: [item], again: [] }),
      { now: t1 + HOUR_MS, cooldownMs: 4 * HOUR_MS }
    )
    expect(turn3).toBeNull()
  })

  it('suppresses commentless owner moves to Waiting or Needs you with no active linked work', () => {
    const uid = addItem(BOT_A, CHAT_A, 'Release prep', 'working', T0)
    const toWaiting = items.ownerStatus(
      { uids: [uid], to: 'waiting', note: 'Waiting on vendor' },
      OWNER,
      T0 + 1
    )
    expect(toWaiting.items).toEqual([{ uid, eventId: expect.any(Number), woke: false }])
    expect(items.owedMail(0).mails).toEqual([])

    const toNeedsYou = items.ownerStatus({ uids: [uid], to: 'needs_you' }, OWNER, T0 + 2)
    expect(toNeedsYou.items).toEqual([{ uid, eventId: expect.any(Number), woke: false }])
    expect(items.owedMail(0).mails).toEqual([])

    // Live linked worker fails closed: still wakes so bot can stop or redirect it.
    const linkedUid = addItem(BOT_A, CHAT_A, 'Active deploy', 'working', T0)
    items.link(linkedUid, [{ kind: 'dispatch', ref: 'ctx_live' }], botActor(BOT_A, CHAT_A), {}, T0)
    const waitingWithWork = items.ownerStatus(
      { uids: [linkedUid], to: 'waiting', note: 'Hold deploy' },
      OWNER,
      T0 + 3
    )
    expect(waitingWithWork.items).toEqual([
      { uid: linkedUid, eventId: expect.any(Number), woke: true }
    ])

    // Owner comment MUST still wake immediately.
    const withComment = items.ownerStatus(
      { uids: [uid], to: 'waiting', note: 'Waiting on vendor', comment: 'Ping them tomorrow' },
      OWNER,
      T0 + 4
    )
    expect(withComment.items).toEqual([{ uid, eventId: expect.any(Number), woke: true }])
  })
})

describe('waiting check-back batching, routine mail coalescing, and urgent wake non-regression', () => {
  it('batches staggered 3-day Waiting check-backs per bot within the throttle window', async () => {
    const uid1 = addItem(BOT_A, CHAT_A, 'Wait one', 'waiting', T0)
    const uid2 = addItem(BOT_A, CHAT_A, 'Wait two', 'waiting', T0 + 30 * 60 * 1000)
    const uid3 = addItem(BOT_A, CHAT_A, 'Wait three', 'waiting', T0 + 90 * 60 * 1000)
    const changedBatches: number[] = []
    let mailSends = 0
    const driver = new BotItemWaitingCheckBacks({
      bots: () => [{ id: BOT_A, paused: false, systemWakeThrottle: 4 }],
      automations: () => [],
      existingStore: async () => ({
        itemsLinking: async (kind, refs) => items.itemsLinking(kind, refs),
        nextWaitingCheckBackAt: async (botIds, skipUids, throttleMsByBot) =>
          items.nextWaitingCheckBackAt(botIds, skipUids, throttleMsByBot),
        waitingCheckBacks: async (now, botIds, skipUids, throttleMsByBot) =>
          items.waitingCheckBacks(now, botIds, skipUids, throttleMsByBot)
      }),
      changed: (batch) => changedBatches.push(batch.length),
      sendOwedMail: async () => {
        mailSends += 1
      }
    })

    // Item 1 hits 3 days -> fires first check-back.
    const firstDue = T0 + BOT_ITEM_WAITING_CHECK_BACK_MS
    await driver.tick(firstDue)
    expect(changedBatches).toEqual([1])
    expect(mailSends).toBe(1)

    // Items 2 and 3 hit 3 days inside the 4h window -> ZERO duplicate wake-ups!
    await driver.tick(firstDue + 30 * 60 * 1000)
    await driver.tick(firstDue + 90 * 60 * 1000)
    expect(changedBatches).toEqual([1])
    expect(mailSends).toBe(1)
    expect(items.events(uid1, 0, 20).some((e) => e.actor.kind === 'orca')).toBe(true)
    expect(items.events(uid2, 0, 20).some((e) => e.actor.kind === 'orca')).toBe(false)
    expect(items.events(uid3, 0, 20).some((e) => e.actor.kind === 'orca')).toBe(false)

    // Once 4h cooldown elapses, items 2 and 3 batch into ONE digest wake-up together!
    await driver.tick(firstDue + 4 * HOUR_MS)
    expect(changedBatches).toEqual([1, 2])
    expect(mailSends).toBe(2)
    expect(items.events(uid2, 0, 20).some((e) => e.actor.kind === 'orca')).toBe(true)
    expect(items.events(uid3, 0, 20).some((e) => e.actor.kind === 'orca')).toBe(true)
  })

  it('coalesces routine automated ORCA:ITEMS mail while NEVER delaying owner comments, plain-text payloads, worker_done, ask, or escalations', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    try {
      const mailbox = `orca_session_id:${CHAT_A}`
      const burst = new StructuredMailBurstWait({
        getDb: () => db,
        idle: async () => true,
        redrive: () => undefined
      })
      const routine = db.messages.insertMessage({
        from: BOT_ITEM_MAIL_SENDER,
        to: mailbox,
        type: 'status',
        subject: 'Orca checked back',
        body: '- Item 1 has waited 3 days.',
        payload: JSON.stringify({ routineSystemWake: true, botItems: [{ uid: 'u1', number: 1 }] }),
        orcaAuthored: 'item-mail'
      })
      expect(
        await burst.waits(db, mailbox, CHAT_A, [db.inbox.getMessageById(routine.id)!], true)
      ).toBe(true)

      // A second routine check-back stays held in the burst window.
      db.messages.insertMessage({
        from: BOT_ITEM_MAIL_SENDER,
        to: mailbox,
        type: 'status',
        subject: 'Orca checked back again',
        body: '- Item 2 has waited 3 days.',
        payload: JSON.stringify({ routineSystemWake: true, botItems: [{ uid: 'u2', number: 2 }] }),
        orcaAuthored: 'item-mail'
      })
      expect(await burst.holding(db, mailbox, CHAT_A)).toBe(true)

      // An owner item comment omitting `routineSystemWake` breaks the burst wait immediately!
      db.messages.insertMessage({
        from: BOT_ITEM_MAIL_SENDER,
        to: mailbox,
        type: 'status',
        subject: 'Your owner commented',
        body: 'Ship it now.',
        payload: JSON.stringify({ botItems: [{ uid: 'u2', number: 2, byPerson: true }] }),
        orcaAuthored: 'item-mail'
      })
      expect(await burst.holding(db, mailbox, CHAT_A)).toBe(false)
      burst.end(mailbox)

      // Non-JSON plain-text payload from a non-Orca sender must never throw `malformed JSON`.
      const plainSession = '33333333-3333-4333-8333-333333333333'
      const plainMailbox = `orca_session_id:${plainSession}`
      const plainMsg = db.messages.insertMessage({
        from: 'dispatch:ctx_plain',
        to: plainMailbox,
        type: 'status',
        subject: 'Progress note',
        body: 'Working on step 2',
        payload: 'plain text'
      })
      expect(
        await burst.waits(
          db,
          plainMailbox,
          plainSession,
          [db.inbox.getMessageById(plainMsg.id)!],
          true
        )
      ).toBe(true)
      burst.end(plainMailbox)

      // Urgent wake-ups MUST NOT wait even 1ms — each tested in its own isolated mailbox!
      const urgentCases = [
        {
          from: BOT_ITEM_MAIL_SENDER,
          type: 'status' as const,
          subject: 'Your owner commented',
          payload: JSON.stringify({ botItems: [{ uid: 'u2', number: 2, byPerson: true }] }),
          orcaAuthored: 'item-mail' as const
        },
        {
          from: 'dispatch:ctx_1',
          type: 'worker_done' as const,
          subject: 'Worker finished',
          payload: undefined,
          orcaAuthored: undefined
        },
        {
          from: 'dispatch:ctx_2',
          type: 'question' as const,
          subject: 'Need approval',
          payload: undefined,
          orcaAuthored: undefined
        },
        {
          from: 'dispatch:ctx_3',
          type: 'escalation' as const,
          subject: 'Blocked on credentials',
          payload: undefined,
          orcaAuthored: undefined
        },
        {
          from: 'dispatch:ctx_4',
          type: 'handoff' as const,
          subject: 'Handoff review',
          payload: 'plain text handoff',
          orcaAuthored: undefined
        }
      ]
      for (const [index, spec] of urgentCases.entries()) {
        const sessionId = `44444444-4444-4444-8444-44444444444${index}`
        const caseMailbox = `orca_session_id:${sessionId}`
        const inserted = db.messages.insertMessage({
          from: spec.from,
          to: caseMailbox,
          type: spec.type,
          subject: spec.subject,
          body: spec.subject,
          ...(spec.payload ? { payload: spec.payload } : {}),
          ...(spec.orcaAuthored ? { orcaAuthored: spec.orcaAuthored } : {})
        })
        expect(
          await burst.waits(
            db,
            caseMailbox,
            sessionId,
            [db.inbox.getMessageById(inserted.id)!],
            true
          )
        ).toBe(false)
      }
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('SOUL/MEMORY/topic/skill folding, unanswered reminders, context hint, and settings', () => {
  it('folds repeated SOUL.md, MEMORY.md, topic files, and skill edits into ONE notice on the next real turn', async () => {
    let projects: readonly string[] = ['repo-1']
    let listedCalls = 0
    const initialTopicRead = Promise.withResolvers<void>()
    const fs = {
      ...localBotHomeFilesystem,
      readText: async (filePath: string) => {
        const text = await localBotHomeFilesystem.readText(filePath)
        if (filePath.endsWith('release.md')) {
          initialTopicRead.resolve()
        }
        return text
      }
    }
    const context = createBotTurnContext(fs, undefined, undefined, undefined, undefined, {
      projects: () => projects,
      launchScanned: () => ['repo-1'],
      listed: async (_botId, ids) => {
        listedCalls += 1
        return ids.length > 0 ? `Skills for ${ids.join(',')}` : null
      }
    })
    context.launched(
      CHAT_A,
      BOT_A,
      dir,
      { soul: '# Bot\nOriginal soul.\n', memory: '- 2027-01-01 Initial fact\n' },
      true,
      { block: '', name: 'Alpha', delivered: true, rebuilt: false, recorded: null },
      false
    )
    await initialTopicRead.promise

    // Multiple edits while idle produce zero standalone wakes and coalesce cleanly.
    writeFileSync(join(dir, 'SOUL.md'), '# Bot\nDraft 1.\n')
    writeFileSync(join(dir, 'SOUL.md'), '# Bot\nFinal soul.\n')
    writeFileSync(join(dir, 'MEMORY.md'), '- 2027-01-01 Initial fact\n- 2027-01-02 Draft fact\n')
    writeFileSync(join(dir, 'MEMORY.md'), '- 2027-01-01 Initial fact\n- 2027-01-02 Final fact\n')
    writeFileSync(
      join(dir, 'memory', 'release.md'),
      '- 2027-01-01 Release on Tuesdays\n- 2027-01-02 Draft step\n'
    )
    writeFileSync(
      join(dir, 'memory', 'release.md'),
      '- 2027-01-01 Release on Tuesdays\n- 2027-01-02 Final step\n'
    )
    projects = ['repo-1', 'repo-2']
    projects = ['repo-1', 'repo-3']
    expect(listedCalls).toBe(0)

    const msg: AgentJournalMessageItem = {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'Owner message' }]
    }
    const plan = await context.plan(CHAT_A, msg, undefined)
    expect(listedCalls).toBe(1)
    expect(plan?.text).toContain('Final soul.')
    expect(plan?.text).not.toContain('Draft 1.')
    expect(plan?.text).toContain('Final fact')
    expect(plan?.text).not.toContain('Draft fact')
    expect(plan?.text).toContain('Final step')
    expect(plan?.text).not.toContain('Draft step')
    expect(plan?.text).toContain('Skills for repo-1,repo-3')
    plan?.given({ instructionsRecorded: true })

    // Reverting an edit before the next real turn emits ZERO notice.
    writeFileSync(join(dir, 'SOUL.md'), '# Bot\nTemporary.\n')
    writeFileSync(join(dir, 'SOUL.md'), '# Bot\nFinal soul.\n')
    expect(await context.plan(CHAT_A, msg, undefined)).toBeNull()
  })

  it('persists systemWakeThrottle and systemWakeContext on BotSchema with defaults and safe fallback', () => {
    const base = {
      id: BOT_A,
      name: 'Alpha',
      hostId: 'local' as const,
      folder: 'alpha',
      folderWorkspaceId: 'ws-alpha',
      agent: 'claude' as const,
      avatar: null,
      paused: false,
      notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
      members: [],
      slack: null,
      linear: null,
      github: null,
      chatSessionId: CHAT_A,
      createdAt: T0,
      updatedAt: T0
    }
    const parsed = BotSchema.parse({ ...base, systemWakeThrottle: 8, systemWakeContext: 'new' })
    expect(parsed).toMatchObject({ systemWakeThrottle: 8, systemWakeContext: 'new' })
    expect(botSystemWakeThrottleMs(parsed.systemWakeThrottle)).toBe(8 * HOUR_MS)
    expect(botSystemWakeThrottleMs('never')).toBeNull()
    expect(botWaitingCheckBackThrottleMs('never')).toBe(4 * HOUR_MS)
    expect(botSystemWakeThrottleMs(undefined)).toBe(4 * HOUR_MS)

    // Malformed values fall back cleanly instead of rejecting the bot record.
    const salvaged = BotSchema.parse({ ...base, systemWakeThrottle: 999, systemWakeContext: 'bad' })
    expect(salvaged.systemWakeThrottle).toBeUndefined()
    expect(salvaged.systemWakeContext).toBeUndefined()
  })

  it('throttles repeated unanswered-question reminders within the cooldown window and fires again after cooldown', () => {
    const counts = new Map<string, BotPersonTurnsState>()
    let saved: string | undefined
    for (let turn = 1; turn <= 5; turn += 1) {
      const note = botUnansweredQuestionNote(
        counts,
        CHAT_A,
        true,
        saved,
        '[Orca: still unanswered]',
        {
          now: T0 + turn * 1_000,
          cooldownMs: 4 * HOUR_MS
        }
      )
      note?.given()
      saved = note?.turns
      expect(note?.text).toBe(turn === 5 ? '[Orca: still unanswered]' : '')
    }
    expect(saved).toMatch(/^5@/)

    // 5 more turns inside 4h cooldown emit ZERO duplicate reminders (even after simulated restart).
    const restarted = new Map<string, BotPersonTurnsState>()
    for (let turn = 6; turn <= 10; turn += 1) {
      const note = botUnansweredQuestionNote(
        restarted,
        CHAT_A,
        true,
        saved,
        '[Orca: still unanswered]',
        { now: T0 + HOUR_MS + turn * 1_000, cooldownMs: 4 * HOUR_MS }
      )
      note?.given()
      saved = note?.turns
      expect(note?.text).toBe('')
    }

    // Once 4h cooldown elapses, the next person turn fires ONE reminder again.
    const afterCooldown = botUnansweredQuestionNote(
      restarted,
      CHAT_A,
      true,
      saved,
      '[Orca: still unanswered]',
      { now: T0 + 4 * HOUR_MS + 10_000, cooldownMs: 4 * HOUR_MS }
    )
    expect(afterCooldown?.text).toBe('[Orca: still unanswered]')
  })

  it('emits context-size hint once per 50K boundary >= 100K and resets after compaction', () => {
    const memo = new Map<string, number>()
    expect(botContextSizeHint(memo, CHAT_A, 85_000)).toBeNull()

    const at120k = botContextSizeHint(memo, CHAT_A, 120_000)
    expect(at120k?.text).toBe(
      '[Orca: this chat is ~120K tokens; hand off or start a fresh chat if it gets long.]'
    )
    at120k?.given()

    // Same 100K–149K bucket stays quiet.
    expect(botContextSizeHint(memo, CHAT_A, 145_000)).toBeNull()

    // Crossing 150K emits once.
    const at210k = botContextSizeHint(memo, CHAT_A, 210_000)
    expect(at210k?.text).toBe(
      '[Orca: this chat is ~210K tokens; hand off or start a fresh chat if it gets long.]'
    )
    at210k?.given()

    // Compacting below 100K clears the bucket so crossing 100K again warns cleanly.
    expect(botContextSizeHint(memo, CHAT_A, 30_000)).toBeNull()
    expect(botContextSizeHint(memo, CHAT_A, 105_000)?.text).toContain('~105K tokens')

    expect(
      extractContextTokens({
        used: {
          kind: 'estimate',
          capturedAt: T0,
          usage: {
            inputTokens: 10_000,
            cacheReadInputTokens: 190_000,
            cacheCreationInputTokens: 5_000,
            outputTokens: 1_000
          }
        }
      })
    ).toBe(205_000)
  })

  it('routes routine check-backs to a fresh context only when opted in, keeping owner comments in the real chat', () => {
    const item = items.get(addItem(BOT_A, CHAT_A, 'Wait check', 'waiting', T0))!
    const checkBackChange = [
      {
        item,
        event: {
          id: 1,
          itemUid: item.uid,
          kind: 'commented' as const,
          actor: { kind: 'orca' as const, why: BOT_ITEM_WAITING_CHECK_BACK_WHY },
          data: { text: 'Waited 3 days.' },
          createdAt: T0
        },
        workIsFor: undefined
      }
    ]
    const ownerChange = [
      {
        item,
        event: {
          id: 2,
          itemUid: item.uid,
          kind: 'commented' as const,
          actor: OWNER,
          data: { text: 'Ship it now' },
          createdAt: T0
        },
        workIsFor: undefined
      }
    ]
    expect(shouldRouteItemWakeToFreshContext({ systemWakeContext: 'home' }, checkBackChange)).toBe(
      false
    )
    expect(shouldRouteItemWakeToFreshContext({ systemWakeContext: 'new' }, checkBackChange)).toBe(
      true
    )
    expect(shouldRouteItemWakeToFreshContext({ systemWakeContext: 'new' }, ownerChange)).toBe(false)
    expect(
      formatFreshContextSystemWakePrompt({ subject: 'Orca checked back', body: '- Item 1' })
    ).toContain('running in a fresh chat')
  })

  it('dedupes fresh-context routine check-backs durably across host restarts before markMailSent', async () => {
    const dbPath = join(dir, 'fresh-wake.sqlite')
    let firstDb: OrchestrationDb | null = new OrchestrationDb(dbPath)
    let secondDb: OrchestrationDb | null = null
    try {
      const bot = BotSchema.parse({
        id: BOT_A,
        name: 'Alpha',
        hostId: 'local',
        folder: 'alpha',
        folderWorkspaceId: 'ws-alpha',
        agent: 'claude',
        avatar: null,
        paused: false,
        notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
        members: [],
        slack: null,
        linear: null,
        github: null,
        chatSessionId: CHAT_A,
        systemWakeContext: 'new',
        createdAt: T0,
        updatedAt: T0
      })
      const item = items.get(addItem(BOT_A, CHAT_A, 'Wait check', 'waiting', T0))!
      const owed = {
        id: 42,
        ownerBotId: BOT_A,
        chatId: CHAT_A,
        askedByChatId: null,
        changes: [
          {
            item,
            event: {
              id: 42,
              itemUid: item.uid,
              kind: 'commented' as const,
              actor: { kind: 'orca' as const, why: BOT_ITEM_WAITING_CHECK_BACK_WHY },
              data: { text: 'Waited 3 days.' },
              createdAt: T0
            },
            workIsFor: undefined
          }
        ]
      }
      const mail = { subject: 'Orca checked back', body: '- Item 1 has waited 3 days.' }
      const messageId = 'msg_item_42'

      // A definitive pre-delivery start failure discards the pending receipt so a retry recovers.
      let attempts = 0
      expect(
        await sendRoutineItemWakeInFreshContext({
          runtime: makeRuntime(),
          db: firstDb,
          bot,
          owed,
          mail,
          messageId,
          isFor: OWNER_ACTS_FOR,
          startConversation: async () => {
            attempts += 1
            throw new Error('host shutting down')
          }
        })
      ).toBe(false)
      expect(attempts).toBe(1)
      expect(wasFreshItemWakeSent(firstDb, messageId)).toBe(false)

      // Next attempt succeeds and commits durable completion before markMailSent runs.
      let starts = 0
      const startOk = async (_target: typeof bot, input: { beforeDelivery?: () => boolean }) => {
        input.beforeDelivery?.()
        starts += 1
        return { sessionId: `fresh-${starts}`, clientMessageId: messageId, fingerprint: 'fp' }
      }
      expect(
        await sendRoutineItemWakeInFreshContext({
          runtime: makeRuntime(),
          db: firstDb,
          bot,
          owed,
          mail,
          messageId,
          isFor: OWNER_ACTS_FOR,
          startConversation: startOk
        })
      ).toBe(true)
      expect(starts).toBe(1)
      expect(wasFreshItemWakeSent(firstDb, messageId)).toBe(true)

      // Simulate restart before markMailSent: reopen SQLite with fresh in-memory state.
      firstDb.close()
      firstDb = null
      secondDb = new OrchestrationDb(dbPath)
      expect(wasFreshItemWakeSent(secondDb, messageId)).toBe(true)
      expect(
        await sendRoutineItemWakeInFreshContext({
          runtime: makeRuntime(),
          db: secondDb,
          bot,
          owed,
          mail,
          messageId,
          isFor: OWNER_ACTS_FOR,
          startConversation: startOk
        })
      ).toBe(true)
      expect(starts).toBe(1)
    } finally {
      firstDb?.close()
      secondDb?.close()
    }
  })
})
