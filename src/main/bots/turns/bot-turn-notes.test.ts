import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choices'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentSessionContextUsage } from '#shared/agent-session/conversation-context/agent-session-context-usage'
import { mergeLiveContextUsage } from '#shared/agent-session/conversation-context/structured-agent-session-context-usage'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { BotAgent } from '#shared/bot-types'
import { OWNER_ACTS_FOR } from '#shared/bots/access/bot-acts-for'
import { readUnsettledDispatchChains } from '../../runtime/orchestration/db/dispatch-context/unsettled-dispatch-chains-read'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { orchestrationReader } from '../../runtime/orchestration/db/reader-worker/orchestration-reader-client'
import { readBotActiveWork } from '../work/bot-active-work-read'
import type { BotItemRecord } from '../items/bot-items-schema'
import type { BotIdleDigestState } from '../items/bot-idle-items-digest'
import { botIdleItemsNote } from '../items/bot-idle-items-note'
import { BotItemsStore } from '../items/bot-items-store'
import { readStoppedItem } from '../items/bot-stopped-item'
import { localBotHomeFilesystem } from '../workspaces/bot-home'
import { botRecentChatsSection } from '../chats/bot-recent-chats'
import { botShareAsker } from '../team-share/bot-share-chats'
import { BOT_WORK_NOTE_TIMEOUT_MS } from '../work/bot-work-record'
import { extractContextTokens } from './bot-context-size-hint'
import { type BotPersonTurnsState, botUnansweredQuestionNote } from './bot-unanswered-question-note'
import { createBotTurnAudience } from './bot-turn-audience'
import { createBotTurnContext } from './bot-turn-context'
import { createBotTurnNotes } from './bot-turn-notes'

const BOT = 'bot-1'
const OWNER_CHAT = '11111111-1111-4111-8111-111111111111'
const TEAMMATE_CHAT = '22222222-2222-4222-8222-222222222222'
const NOW = 1_800_000_000_000

let directory = ''
let db: OrchestrationDb
let items: BotItemsStore

const KIM_SHARE = {
  kind: 'account' as const,
  shareId: 'share-2',
  accountId: 'acct-2',
  name: 'Kim',
  email: 'kim@example.com',
  addedAt: 1
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orca-bot-turn-notes-'))
  writeFileSync(join(directory, 'SOUL.md'), '# Bot\n')
  writeFileSync(join(directory, 'MEMORY.md'), '# Memory\n')
  db = new OrchestrationDb(':memory:')
  // The reader thread can't open an in-memory database: its real query runs here.
  vi.spyOn(orchestrationReader(), 'read').mockImplementation(async (connection) =>
    readUnsettledDispatchChains(connection, 100)
  )
  db.botConversationActsFor.recordBotConversationActsFor(OWNER_CHAT, {
    actsFor: [...OWNER_ACTS_FOR]
  })
  // As a teammate's New chat records it (startBotShareSession).
  db.botConversationActsFor.recordBotConversationActsFor(TEAMMATE_CHAT, {
    actsFor: [
      botShareAsker({ shares: [KIM_SHARE] }, { kind: 'bot-share', botId: BOT, accountId: 'acct-2' })
    ]
  })
  items = BotItemsStore.open(':memory:')
  for (const [chatId, title, actsForAccounts] of [
    [OWNER_CHAT, 'Owner invite delay', null],
    [TEAMMATE_CHAT, 'Teammate report draft', ['acct-2']]
  ] as const) {
    items.add(
      {
        ownerBotId: BOT,
        chatId,
        source: { kind: 'home', title: null },
        actsForAccounts,
        title,
        status: 'working',
        links: []
      },
      { kind: 'bot', botId: BOT, chatId },
      NOW
    )
  }
})
afterEach(() => {
  vi.restoreAllMocks()
  items.dispose()
  db.close()
  rmSync(directory, { recursive: true, force: true })
})

// The runtime members the live-work read uses: the real item store, and no workers but `liveWorker`.
const runtime = (liveWorker?: string, automations: { id: string; enabled: boolean }[] = []) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: readBotActiveWork reads only these members
  ({
    parts: {
      orchestration: { getOrchestrationDb: () => db },
      commands: { automations: { list: () => automations } },
      bots: {
        botItems: {
          store: () => ({
            list: async (query: Parameters<BotItemsStore['list']>[0]) => items.list(query),
            chatsWithWork: async (...args: Parameters<BotItemsStore['chatsWithWork']>) =>
              items.chatsWithWork(...args),
            stopped: async (query: Parameters<BotItemsStore['stopped']>[0]) => items.stopped(query)
          }),
          views: async (records: BotItemRecord[]) =>
            records.map((record) => ({
              ...record,
              links: items.links(record.uid).flatMap(({ kind, ref }) => {
                const active = automations.some(({ id, enabled }) => enabled && id === ref)
                return active || ref === liveWorker ? [{ kind, ref, state: 'working', active }] : []
              }),
              wait: null,
              chat: { id: record.chatId }
            }))
        },
        botWork: { listActive: async () => [] },
        records: { list: () => [] }
      }
    }
  }) as never

// Each fixture chat is its own session.
const stoppedItemOf = (turn: Parameters<typeof readStoppedItem>[1]) =>
  readStoppedItem(runtime(), turn, () => (chatId) => chatId)

async function turnText(
  sessionId: string,
  typedBy?: AgentJournalMessageItem['typedBy'],
  { agent, recentTitle = 'Owner debugging chat' }: { agent?: BotAgent; recentTitle?: string } = {}
): Promise<string> {
  const notes = createBotTurnNotes({
    audience: createBotTurnAudience({
      parts: {
        orchestration: {
          getOrchestrationDb: () => db,
          getExistingOrchestrationDb: () => db
        },
        commands: {
          automations: {
            listRuns: () => [],
            show: () => {
              throw new Error('none')
            }
          }
        }
      },
      lookAround: { botOfLook: () => null, botOfTidyUp: () => null }
    }),
    agent: () => agent,
    recentChats: async (_botId, _sessionId, sessionAgent) =>
      botRecentChatsSection(
        'Bot',
        [
          {
            id: OWNER_CHAT,
            title: recentTitle,
            lastActivityAt: NOW - 60_000,
            lastSaid: 'Owner reply',
            workers: [],
            self: false
          }
        ],
        NOW,
        sessionAgent
      ),
    activeWork: (botId, scope, turn) => readBotActiveWork(runtime(), botId, scope, turn),
    choices: () => BOT_WORK_CHOICE_DEFAULTS,
    bot: () => ({ shares: [KIM_SHARE] }),
    stoppedItem: (turn) => stoppedItemOf(turn)
  })
  const context = createBotTurnContext(
    localBotHomeFilesystem,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    notes.recentChats,
    notes.turnNote
  )
  context.launched(
    sessionId,
    BOT,
    directory,
    { soul: '# Bot\n', memory: '# Memory\n' },
    true,
    {
      block: '',
      name: 'Bot',
      delivered: true,
      rebuilt: false,
      recorded: null
    },
    false
  )
  const hi: AgentJournalMessageItem = {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'hi' }],
    ...(typedBy ? { typedBy } : {})
  }
  const plan = await context.plan(sessionId, hi, undefined)
  return plan?.text ?? ''
}

it('batches stale In progress items once per cooldown window, excluding Waiting and recent items', async () => {
  const actor = { kind: 'bot' as const, botId: BOT, chatId: OWNER_CHAT }
  const hour = 60 * 60 * 1000
  const staleNow = NOW + 5 * hour
  const [item] = items.list({
    botId: BOT,
    statuses: ['working'],
    chatIds: [OWNER_CHAT],
    limit: 1
  }).items
  // As after a restart: only what the chat's record saved is known.
  const readAt = (at: number) =>
    readStoppedItem(
      runtime(),
      {
        botId: BOT,
        sessionId: OWNER_CHAT,
        access: { kind: 'people', accounts: null },
        agent: undefined,
        from: undefined,
        now: () => at
      },
      () => (chatId) => chatId
    )
  const noteAfter = (saved: string | undefined, at: number) =>
    botIdleItemsNote(new Map(), OWNER_CHAT, saved, readAt(at), { now: at })
  // What the chat's record holds from the build before reads as nothing said.
  const first = await noteAfter('[[7,"e10"]]', staleNow)
  expect(first?.text).toBe(
    '[Orca: Item 1 "Owner invite delay" is In progress with no live worker or wake-up linked.]'
  )
  // Inside cooldown window: no repeat nudge.
  expect(await noteAfter(first?.idleKey, staleNow + hour)).toBeNull()
  // Waiting items are never nudged even after cooldown.
  items.comment(item.uid, 'Still on it', actor, [], staleNow)
  items.set(item.uid, { status: 'waiting', note: 'the deploy' }, actor, staleNow)
  expect(await noteAfter(first?.idleKey, staleNow + 5 * hour)).toBeNull()

  // Multiple stale In progress items batch into ONE digest after cooldown, and unsay restores prior key.
  const backAt = staleNow + 5 * hour
  items.set(item.uid, { status: 'working' }, actor, backAt)
  for (const title of ['Part 1', 'Part 2']) {
    items.add(
      {
        ownerBotId: BOT,
        chatId: OWNER_CHAT,
        source: { kind: 'home', title: null },
        actsForAccounts: null,
        title,
        status: 'working',
        links: []
      },
      actor,
      backAt
    )
  }
  const digestMemo = new Map<string, BotIdleDigestState>()
  const digestAt = backAt + 5 * hour
  const digest = await botIdleItemsNote(digestMemo, OWNER_CHAT, first?.idleKey, readAt(digestAt), {
    now: digestAt
  })
  expect(digest?.text).toContain('3 items are In progress')
  expect(digest?.text).toContain('Part 1')
  expect(digest?.text).toContain('Part 2')
  digest?.given()
  // Committed in-memory memo throttles another digest even when persisted receipt is still stale.
  expect(
    await botIdleItemsNote(digestMemo, OWNER_CHAT, first?.idleKey, readAt(digestAt), {
      now: digestAt
    })
  ).toBeNull()
  const unsaid = digest?.unsay?.()
  const unsaidIdle = typeof unsaid === 'string' ? unsaid : unsaid?.idleItems
  expect(unsaidIdle).toBe(first?.idleKey)
  expect(
    (
      await botIdleItemsNote(digestMemo, OWNER_CHAT, unsaidIdle, readAt(digestAt), {
        now: digestAt
      })
    )?.text
  ).toContain('3 items are In progress')
  expect(await noteAfter(digest?.idleKey, digestAt + hour)).toBeNull()
})

it('restores unanswered-question reminder cooldown and personTurns receipt when an unrun turn is withdrawn', async () => {
  const hour = 60 * 60 * 1000
  let clock = NOW
  const notes = createBotTurnNotes({
    audience: createBotTurnAudience({
      parts: {
        orchestration: {
          getOrchestrationDb: () => db,
          getExistingOrchestrationDb: () => db
        },
        commands: {
          automations: {
            listRuns: () => [],
            show: () => {
              throw new Error('none')
            }
          }
        }
      },
      lookAround: { botOfLook: () => null, botOfTidyUp: () => null }
    }),
    agent: () => undefined,
    recentChats: async () => null,
    activeWork: async () => ({ text: '', key: 'none', needsYou: [] }),
    bot: () => ({ shares: [], systemWakeThrottle: 4 }),
    choices: () => BOT_WORK_CHOICE_DEFAULTS,
    stoppedItem: () => async () => ({ items: [], again: [] }),
    now: () => clock
  })
  const context = createBotTurnContext(
    localBotHomeFilesystem,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    notes.recentChats,
    notes.turnNote
  )
  context.launched(
    OWNER_CHAT,
    BOT,
    directory,
    { soul: '# Bot\n', memory: '# Memory\n' },
    true,
    { block: '', name: 'Bot', delivered: true, rebuilt: false, recorded: null },
    false
  )
  const msg: AgentJournalMessageItem = {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'Checking in' }]
  }
  for (let turn = 1; turn <= 4; turn += 1) {
    clock += 1_000
    const plan = await context.plan(OWNER_CHAT, msg, undefined, `m-${turn}`)
    expect(plan?.text ?? '').not.toContain('still unanswered')
    plan?.given({ instructionsRecorded: true })
  }

  // 5th person turn carries the reminder, then is withdrawn before it ever ran.
  clock += 1_000
  const fifth = await context.plan(OWNER_CHAT, msg, undefined, 'm-5')
  expect(fifth?.text).toContain('still unanswered')
  fifth?.given({ instructionsRecorded: true })

  const withdrawn = context.unrun?.(OWNER_CHAT, 'm-5')
  expect(withdrawn?.keys.personTurns).toBe('4')

  // The very next person turn (well inside the 4h cooldown) must still receive the reminder.
  clock += 1_000
  const retry = await context.plan(OWNER_CHAT, msg, undefined, 'm-6')
  expect(retry?.text).toContain('still unanswered')
  retry?.given({ instructionsRecorded: true })

  // Even a freshly restarted instance seeded from the withdrawn receipt emits on the next turn.
  const freshNotes = createBotTurnNotes({
    audience: createBotTurnAudience({
      parts: {
        orchestration: {
          getOrchestrationDb: () => db,
          getExistingOrchestrationDb: () => db
        },
        commands: {
          automations: {
            listRuns: () => [],
            show: () => {
              throw new Error('none')
            }
          }
        }
      },
      lookAround: { botOfLook: () => null, botOfTidyUp: () => null }
    }),
    agent: () => undefined,
    recentChats: async () => null,
    activeWork: async () => ({ text: '', key: 'none', needsYou: [] }),
    bot: () => ({ shares: [], systemWakeThrottle: 4 }),
    choices: () => BOT_WORK_CHOICE_DEFAULTS,
    stoppedItem: () => async () => ({ items: [], again: [] }),
    now: () => clock + hour
  })
  const afterRestart = await freshNotes.turnNote(OWNER_CHAT, BOT, msg, 'm-restart', {
    personTurns: withdrawn?.keys.personTurns
  })
  expect(afterRestart?.text).toContain('still unanswered')
})

it('emits context-size hint from retained context facts after live overlay clears, while honoring newer live overrides', async () => {
  const retained: AgentSessionContextUsage = {
    used: {
      kind: 'report',
      model: 'claude-sonnet',
      usedTokens: 122_000,
      windowTokens: 200_000,
      percentage: 61,
      categories: [],
      capturedAt: NOW
    }
  }
  let live: AgentSessionContextUsage | null = null
  const notes = createBotTurnNotes({
    audience: createBotTurnAudience({
      parts: {
        orchestration: {
          getOrchestrationDb: () => db,
          getExistingOrchestrationDb: () => db
        },
        commands: {
          automations: {
            listRuns: () => [],
            show: () => {
              throw new Error('none')
            }
          }
        }
      },
      lookAround: { botOfLook: () => null, botOfTidyUp: () => null }
    }),
    agent: () => undefined,
    recentChats: async () => null,
    activeWork: async () => ({ text: '', key: 'none', needsYou: [] }),
    bot: () => ({ shares: [], systemWakeThrottle: 4 }),
    choices: () => BOT_WORK_CHOICE_DEFAULTS,
    stoppedItem: () => async () => ({ items: [], again: [] }),
    contextTokens: async () => extractContextTokens(mergeLiveContextUsage(retained, live)),
    now: () => NOW
  })
  const msg: AgentJournalMessageItem = {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'Next turn after settle' }]
  }

  // Settled turn cleared live overlay (`live === null`), yet retained >100K fact emits the hint.
  const settledTurn = await notes.turnNote(OWNER_CHAT, BOT, msg, 'm-ctx-1')
  expect(settledTurn?.text).toContain('~122K tokens')
  settledTurn?.given()

  // Newer live mid-turn overlay overrides retained facts when crossing 150K.
  live = {
    used: {
      kind: 'estimate',
      capturedAt: NOW + 5_000,
      usage: {
        inputTokens: 10_000,
        cacheReadInputTokens: 150_000,
        cacheCreationInputTokens: 5_000,
        outputTokens: 500
      }
    }
  }
  const midTurn = await notes.turnNote(OWNER_CHAT, BOT, msg, 'm-ctx-2')
  expect(midTurn?.text).toContain('~165K tokens')
  midTurn?.given()

  // Live compaction (`kind: 'unknown'` newer than retained) resets the hint cleanly.
  live = { used: { kind: 'unknown', capturedAt: NOW + 10_000 } }
  expect((await notes.turnNote(OWNER_CHAT, BOT, msg, 'm-ctx-3'))?.text ?? '').not.toContain(
    'tokens'
  )
})

it('preserves remembered context-size hint bucket when contextTokens rejects or times out, resetting only on successful null', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    let mode: 'ok-122k' | 'reject' | 'timeout' | 'ok-null' = 'ok-122k'
    const notes = createBotTurnNotes({
      audience: createBotTurnAudience({
        parts: {
          orchestration: {
            getOrchestrationDb: () => db,
            getExistingOrchestrationDb: () => db
          },
          commands: {
            automations: {
              listRuns: () => [],
              show: () => {
                throw new Error('none')
              }
            }
          }
        },
        lookAround: { botOfLook: () => null, botOfTidyUp: () => null }
      }),
      agent: () => undefined,
      recentChats: async () => null,
      activeWork: async () => ({ text: '', key: 'none', needsYou: [] }),
      bot: () => ({ shares: [], systemWakeThrottle: 4 }),
      choices: () => BOT_WORK_CHOICE_DEFAULTS,
      stoppedItem: () => async () => ({ items: [], again: [] }),
      contextTokens: async () => {
        if (mode === 'reject') {
          throw new Error('journal temporarily unreadable')
        }
        if (mode === 'timeout') {
          return new Promise<number | null>(() => undefined)
        }
        return mode === 'ok-122k' ? 122_000 : null
      },
      now: () => NOW
    })
    const msg: AgentJournalMessageItem = {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'Next turn' }]
    }

    // First turn receives the ~122K hint.
    const first = await notes.turnNote(OWNER_CHAT, BOT, msg, 'm-err-1')
    expect(first?.text).toContain('~122K tokens')
    first?.given()

    // A rejected journal read must NOT reset the remembered bucket.
    mode = 'reject'
    expect((await notes.turnNote(OWNER_CHAT, BOT, msg, 'm-err-2'))?.text ?? '').not.toContain(
      'tokens'
    )
    mode = 'ok-122k'
    expect((await notes.turnNote(OWNER_CHAT, BOT, msg, 'm-err-3'))?.text ?? '').not.toContain(
      'tokens'
    )

    // A timed-out context read must NOT reset the remembered bucket either.
    mode = 'timeout'
    const timedOutPromise = notes.turnNote(OWNER_CHAT, BOT, msg, 'm-err-4')
    await vi.advanceTimersByTimeAsync(BOT_WORK_NOTE_TIMEOUT_MS + 10)
    expect((await timedOutPromise)?.text ?? '').not.toContain('tokens')
    mode = 'ok-122k'
    expect((await notes.turnNote(OWNER_CHAT, BOT, msg, 'm-err-5'))?.text ?? '').not.toContain(
      'tokens'
    )

    // Control: a successful null read (e.g. compaction) resets the bucket so crossing 100K hints again.
    mode = 'ok-null'
    expect((await notes.turnNote(OWNER_CHAT, BOT, msg, 'm-err-6'))?.text ?? '').not.toContain(
      'tokens'
    )
    mode = 'ok-122k'
    expect((await notes.turnNote(OWNER_CHAT, BOT, msg, 'm-err-7'))?.text).toContain('~122K tokens')
  } finally {
    vi.useRealTimers()
  }
})

it('shifts lastRemindedTurn down by 1 when an earlier silent turn is withdrawn after a later reminder', () => {
  const hour = 60 * 60 * 1000
  const counts = new Map<string, BotPersonTurnsState>()
  let saved: string | undefined
  for (let turn = 1; turn <= 3; turn += 1) {
    const note = botUnansweredQuestionNote(counts, OWNER_CHAT, true, saved, '[Orca: unanswered]', {
      now: NOW + turn * 1_000,
      cooldownMs: 4 * hour
    })
    note?.given()
    saved = note?.turns
  }

  // Turn A is silent at count 4, then Turn B emits a reminder at count 5.
  const turnA = botUnansweredQuestionNote(counts, OWNER_CHAT, true, saved, '[Orca: unanswered]', {
    now: NOW + 4_000,
    cooldownMs: 4 * hour
  })
  expect(turnA?.text).toBe('')
  turnA?.given()

  const turnB = botUnansweredQuestionNote(
    counts,
    OWNER_CHAT,
    true,
    turnA?.turns,
    '[Orca: unanswered]',
    { now: NOW + 5_000, cooldownMs: 4 * hour }
  )
  expect(turnB?.text).toBe('[Orca: unanswered]')
  turnB?.given()

  // Withdrawing Turn A lowers turns from 5 to 4 AND shifts lastRemindedTurn from 5 to 4.
  const unsaid = turnA?.unsay?.()
  expect(counts.get(OWNER_CHAT)).toMatchObject({
    turns: 4,
    lastRemindedAt: NOW + 5_000,
    lastRemindedTurn: 4
  })
  expect(unsaid?.personTurns).toBe(`4@${(NOW + 5_000).toString(36)}`)

  // Next 4 person turns (turns 5..8) stay quiet, and the 5th person turn after restoration (turn 9) reminds.
  saved = unsaid?.personTurns
  for (let step = 1; step <= 4; step += 1) {
    const silent = botUnansweredQuestionNote(
      counts,
      OWNER_CHAT,
      true,
      saved,
      '[Orca: unanswered]',
      { now: NOW + 5 * hour + step * 1_000, cooldownMs: 4 * hour }
    )
    expect(silent?.text).toBe('')
    silent?.given()
    saved = silent?.turns
  }
  const fifthAfter = botUnansweredQuestionNote(
    counts,
    OWNER_CHAT,
    true,
    saved,
    '[Orca: unanswered]',
    { now: NOW + 5 * hour + 10_000, cooldownMs: 4 * hour }
  )
  expect(fifthAfter?.text).toBe('[Orca: unanswered]')
})

it('clears the reminder cooldown when an earlier silent turn and its following reminder turn are both withdrawn sequentially', () => {
  const hour = 60 * 60 * 1000
  const counts = new Map<string, BotPersonTurnsState>()
  let saved: string | undefined
  for (let turn = 1; turn <= 3; turn += 1) {
    const note = botUnansweredQuestionNote(counts, OWNER_CHAT, true, saved, '[Orca: unanswered]', {
      now: NOW + turn * 1_000,
      cooldownMs: 4 * hour
    })
    note?.given()
    saved = note?.turns
  }

  // Commit silent turn 4, then reminder turn 5.
  const turn4 = botUnansweredQuestionNote(counts, OWNER_CHAT, true, saved, '[Orca: unanswered]', {
    now: NOW + 4_000,
    cooldownMs: 4 * hour
  })
  expect(turn4?.text).toBe('')
  turn4?.given()

  const turn5 = botUnansweredQuestionNote(
    counts,
    OWNER_CHAT,
    true,
    turn4?.turns,
    '[Orca: unanswered]',
    { now: NOW + 5_000, cooldownMs: 4 * hour }
  )
  expect(turn5?.text).toBe('[Orca: unanswered]')
  turn5?.given()

  // Withdraw turn 4 then turn 5 sequentially (as structured-agent-session-unrun-context does).
  const unsaid4 = turn4?.unsay?.()
  expect(unsaid4?.personTurns).toBe(`4@${(NOW + 5_000).toString(36)}`)

  const unsaid5 = turn5?.unsay?.()
  expect(counts.get(OWNER_CHAT)?.turns).toBe(3)
  expect(counts.get(OWNER_CHAT)?.lastRemindedAt).toBeNull()
  expect(counts.get(OWNER_CHAT)?.lastRemindedTurn).toBe(0)
  expect(unsaid5?.personTurns).toBe('3')
})

it('shifts lastRemindedTurn consistently when multiple silent turns before a reminder are withdrawn in ascending order', () => {
  const hour = 60 * 60 * 1000
  const counts = new Map<string, BotPersonTurnsState>()
  const notes = []
  let saved: string | undefined
  for (let turn = 1; turn <= 5; turn += 1) {
    const note = botUnansweredQuestionNote(counts, OWNER_CHAT, true, saved, '[Orca: unanswered]', {
      now: NOW + turn * 1_000,
      cooldownMs: 4 * hour
    })
    note?.given()
    saved = note?.turns
    notes.push(note)
  }
  expect(notes[4]?.text).toBe('[Orca: unanswered]')

  // Withdraw silent turns 2, 3, and 4 in ascending order (2 -> 3 -> 4).
  notes[1]?.unsay?.()
  notes[2]?.unsay?.()
  const unsaid4 = notes[3]?.unsay?.()
  expect(counts.get(OWNER_CHAT)).toMatchObject({
    turns: 2,
    lastRemindedAt: NOW + 5_000,
    lastRemindedTurn: 2
  })
  expect(unsaid4?.personTurns).toBe(`2@${(NOW + 5_000).toString(36)}`)

  // After cooldown, 4 more turns stay quiet (turns 3..6) and turn 7 (5 turns after 2) reminds.
  saved = unsaid4?.personTurns
  for (let step = 1; step <= 4; step += 1) {
    const silent = botUnansweredQuestionNote(
      counts,
      OWNER_CHAT,
      true,
      saved,
      '[Orca: unanswered]',
      { now: NOW + 5 * hour + step * 1_000, cooldownMs: 4 * hour }
    )
    expect(silent?.text).toBe('')
    silent?.given()
    saved = silent?.turns
  }
  const fifthAfter = botUnansweredQuestionNote(
    counts,
    OWNER_CHAT,
    true,
    saved,
    '[Orca: unanswered]',
    { now: NOW + 5 * hour + 10_000, cooldownMs: 4 * hour }
  )
  expect(fifthAfter?.text).toBe('[Orca: unanswered]')
})

it.each(['worker', 'automation'])(
  'names a newer stopped item behind 120 with a live %s, and the oldest once that is idle',
  async (behind) => {
    const actor = { kind: 'bot' as const, botId: BOT, chatId: OWNER_CHAT }
    const source = { kind: 'home' as const, title: null }
    const item = { ownerBotId: BOT, chatId: OWNER_CHAT, source, status: 'working' as const }
    const start = () =>
      db.dispatches.createDispatchContext({
        taskId: db.tasks.createTask({ runId: 'run_legacy_local', spec: 'Work' }).id,
        assigneeHandle: 'worker',
        creator: { kind: 'system' },
        maxDepth: 1
      }).id
    // Its item links the first step; the follow-up is the one still running.
    const worker = start()
    db.db.prepare("UPDATE dispatch_contexts SET status = 'completed' WHERE id = ?").run(worker)
    db.db
      .prepare('UPDATE dispatch_contexts SET follow_up_of_dispatch_id = ? WHERE id = ?')
      .run(worker, start())
    const [first] = items.list({
      botId: BOT,
      statuses: ['working'],
      chatIds: [OWNER_CHAT],
      limit: 1
    }).items
    items.set(first.uid, { status: 'done' }, actor)
    const link =
      behind === 'worker'
        ? { kind: 'dispatch' as const, ref: worker }
        : { kind: 'automation' as const, ref: 'daily' }
    for (let n = 0; n < 120; n++) {
      items.add({ ...item, title: `Live ${n}`, links: [link] }, actor, NOW - 10 * 60 * 60 * 1000)
    }
    items.add(
      { ...item, title: 'Stopped', links: [{ kind: 'automation', ref: 'switched-off' }] },
      actor,
      NOW - 10 * 60 * 60 * 1000
    )
    const turn = {
      botId: BOT,
      sessionId: OWNER_CHAT,
      access: { kind: 'people' as const, accounts: null },
      agent: undefined,
      from: undefined,
      now: () => NOW
    }
    const automations = [
      { id: 'daily', enabled: true },
      { id: 'switched-off', enabled: false }
    ]
    const route = () => (chatId: string) => chatId
    const read = readStoppedItem(runtime(worker, automations), turn, route)
    expect((await read([])).items[0]?.title).toBe('"Stopped"')
    for (let n = 0; n < 48; n++) {
      items.add({ ...item, title: `Free ${n}`, links: [] }, actor, NOW - 10 * 60 * 60 * 1000)
    }
    // The worker's Dispatch is still open, but it has gone quiet.
    const idle = readStoppedItem(runtime(), turn, route)
    expect((await idle([])).items[0]?.title).toBe('"Live 0"')
  }
)

it('never says nothing is live when an item changes status between the reads', async () => {
  const actor = { kind: 'bot' as const, botId: BOT, chatId: OWNER_CHAT }
  const [item] = items.list({
    botId: BOT,
    statuses: ['working'],
    chatIds: [OWNER_CHAT],
    limit: 1
  }).items
  items.add(
    {
      ownerBotId: BOT,
      chatId: OWNER_CHAT,
      source: { kind: 'home', title: null },
      actsForAccounts: null,
      title: 'Tidy the help texts',
      status: 'planned',
      links: []
    },
    actor
  )
  const list = items.list.bind(items)
  vi.spyOn(items, 'list').mockImplementationOnce((query) => {
    const needsYou = list(query)
    items.set(item.uid, { status: 'needs_you', comment: 'Which invite?' }, actor)
    return needsYou
  })
  expect(await turnText(OWNER_CHAT)).not.toContain('no live work now')
  expect(await turnText(OWNER_CHAT)).toContain('needs you: "Owner invite delay"')

  items.set(item.uid, { status: 'done' }, actor)
  expect(await turnText(OWNER_CHAT)).toContain('no live work now. Open items: 1 planned')
})

it("tells a teammate's turn who asks, and lists each person only their own items", async () => {
  const teammate = await turnText(TEAMMATE_CHAT)
  expect(teammate).toContain('"Kim"')
  expect(teammate).toContain('not your owner')
  expect(teammate).toContain('Teammate report draft')
  for (const owners of ['Owner invite delay', 'Owner debugging chat']) {
    expect(teammate).not.toContain(owners)
  }

  const owner = await turnText(OWNER_CHAT)
  expect(owner).toContain('Owner invite delay')
  expect(owner).toContain('Owner debugging chat')
  expect(owner).not.toContain('Teammate report draft')
  expect(owner).not.toContain('not your owner')
})

// An invited person with no linked Orca account is a guest: not a teammate, and not the owner.
it.each([
  { who: 'a Feishu/Lark guest', source: 'lark', role: 'member', hearsOwnerChats: false },
  { who: 'a Slack guest', source: 'slack', role: 'member', hearsOwnerChats: false },
  { who: 'a Discord guest', source: 'discord', role: 'member', hearsOwnerChats: false },
  { who: 'a Telegram guest', source: 'telegram', role: 'member', hearsOwnerChats: false },
  { who: 'a GitHub guest', source: 'github', role: 'member', hearsOwnerChats: false },
  { who: 'another app', source: 'lark', role: null, hearsOwnerChats: false },
  { who: 'the owner on Slack', source: 'slack', role: 'owner', hearsOwnerChats: true },
  {
    who: 'a linked Slack teammate',
    source: 'slack',
    role: 'member',
    viaAccount: 'acct-2',
    hearsOwnerChats: false
  }
] as const)("$who hears the owner's other chats: $hearsOwnerChats", async (row) => {
  const chat = '33333333-3333-4333-8333-333333333333'
  const viaAccount = 'viaAccount' in row ? row.viaAccount : undefined
  db.botConversationActsFor.recordBotConversationActsFor(chat, {
    actsFor: [
      {
        kind: 'person',
        source: row.source,
        userId: 'user-maya',
        name: 'Maya',
        workspaceId: 'workspace-1',
        role: row.role,
        placeKind: 'channel',
        ...(viaAccount ? { viaAccount } : {})
      }
    ]
  })
  const text = await turnText(chat)
  expect(text.includes('Owner debugging chat')).toBe(row.hearsOwnerChats)
  expect(text.includes('Owner reply')).toBe(row.hearsOwnerChats)
  expect(text.includes('a teammate your owner shared you with')).toBe(viaAccount !== undefined)
})
