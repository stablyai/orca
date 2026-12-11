import { expect, it, onTestFinished, vi } from 'vitest'
import { OWNER_ACTS_FOR } from '../../shared/bots/bot-acts-for'
import type { AutomationRunMessage } from '../../shared/automations/automation-run-message'
import { OrcaRuntimeService } from '../runtime/orca-runtime'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { NOTHING_LIVE_KEY, type BotActiveWorkSection } from './bot-active-work'
import { botMessageBody } from './bot-run-message-body'
import { createBotTurnContext } from './bot-turn-context'
import { createBotTurnNotes } from './bot-turn-notes'
import { HELD_BOT_RULES, TAKEN } from './bot-turn-rules.test-fixture'
import { BOT_UNANSWERED_QUESTION_NOTE } from './bot-unanswered-question-note'

const endedTurnCount = vi.hoisted(() => vi.fn<() => Promise<number>>())
vi.mock('./bot-chat-session', () => ({
  requireStructuredHost: async () => ({
    journalReads: async () => ({ endedTurnCount })
  })
}))

vi.mock('./bot-active-work-read', () => ({
  readBotActiveWork: async () => ({
    needsYou: [{ number: 7, key: 'event-1', chatId: 'home', line: '#7 "Which release?"' }]
  })
}))

it.each(['plan', 'launchUpdate'] as const)(
  '%s keeps Needs you prompts for the owner even when an automation takes the fifth turn',
  async (route) => {
    endedTurnCount.mockResolvedValue(4)
    const db = new OrchestrationDb(':memory:')
    onTestFinished(() => db.close())
    db.recordBotConversationActsFor('home', { actsFor: [...OWNER_ACTS_FOR] })
    const runtime = new OrcaRuntimeService(null)
    runtime.setOrchestrationDb(db)
    const context = createBotTurnContext(
      { readText: async () => null, replaceText: async () => false, writeText: async () => false },
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      runtime.botSessions.unansweredQuestionNote
    )
    context.launched('home', 'scout', 'scout', { soul: null, memory: null }, true, HELD_BOT_RULES)
    context.linkedSkillsLaunched('home', 'Updated project skills', false)
    const reply = botMessageBody('ship it')
    const fifth = await context[route]?.('home', reply)
    expect(fifth?.text).toContain(BOT_UNANSWERED_QUESTION_NOTE)
    expect(fifth?.text).toContain('#7 "Which release?"')

    const run = botMessageBody('check', {
      automationRun: {
        runId: 'run-1',
        automation: {
          id: 'auto-1',
          name: 'Check',
          enabled: true,
          nextRunAt: 0,
          updatedAt: 0,
          dtstart: 0,
          rrule: 'FREQ=DAILY',
          workspaceId: 'scout'
        },
        trigger: 'scheduled',
        instructionsLength: 5
      }
    })
    const automated = await context[route]?.('home', run)
    expect(automated?.text).toContain('Updated project skills')
    expect(automated?.text).not.toContain(BOT_UNANSWERED_QUESTION_NOTE)
    expect(automated?.text).not.toContain('#7 "Which release?"')
    automated?.given(TAKEN)

    endedTurnCount.mockResolvedValue(5)
    const owner = await context.plan('home', reply)
    expect(owner?.text).toContain('#7 "Which release?"')
    expect(owner?.text).not.toContain(BOT_UNANSWERED_QUESTION_NOTE)
    expect(owner?.text).not.toContain('Updated project skills')
  }
)

function automationRunFixture(trigger: AutomationRunMessage['trigger']): AutomationRunMessage {
  return {
    runId: `run-${trigger}`,
    automation: {
      id: 'auto-1',
      name: 'Check',
      enabled: true,
      nextRunAt: 0,
      updatedAt: 0,
      dtstart: 0,
      rrule: 'FREQ=DAILY',
      workspaceId: 'scout'
    },
    trigger,
    instructionsLength: 5
  }
}

const NULL_FS = {
  readText: async () => null,
  replaceText: async () => false,
  writeText: async () => false
}

it.each(['scheduled', 'event'] as const)(
  '%s automation runs omit other-chats, live-work, and idle-item notes and leave memos untouched for the next owner turn',
  async (trigger) => {
    const recentChats = vi.fn(async () => ({
      text: 'your other chats:\n- Release check',
      key: 'recent-1'
    }))
    const activeWork = vi.fn<() => Promise<BotActiveWorkSection>>(async () => ({
      text: 'your live work now:\n- #12 Ship fix',
      key: 'work-1',
      needsYou: [{ number: 7, key: 'event-1', chatId: 'home', line: '#7 "Which release?"' }],
      idle: [{ number: 12, key: 'idle-1', chatId: 'home' }]
    }))
    const routeIdleItems = vi.fn(() => (chatId: string) => chatId)
    const notes = createBotTurnNotes({
      audience: (sessionId) =>
        sessionId === 'teammate'
          ? {
              kind: 'teammates',
              people: [{ accountId: 'acct-2', name: 'Kim' }]
            }
          : { kind: 'owner' },
      recentChats,
      activeWork,
      endedTurns: async () => 4,
      bot: () => ({ shares: [] }),
      routeIdleItems
    })
    const context = createBotTurnContext(
      NULL_FS,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      notes.recentChats,
      notes.turnNote
    )
    context.launched('home', 'scout', 'scout', { soul: null, memory: null }, true, HELD_BOT_RULES)
    context.linkedSkillsLaunched('home', 'Updated project skills', false)
    context.launched(
      'teammate',
      'scout',
      'scout',
      { soul: null, memory: null },
      true,
      HELD_BOT_RULES
    )

    const run = botMessageBody('check', { automationRun: automationRunFixture(trigger) })
    const planned = await context.plan('home', run)
    expect(planned?.text).toContain('Updated project skills')
    expect(planned?.text).not.toContain('your other chats')
    expect(planned?.text).not.toContain('your live work now')
    expect(planned?.text).not.toContain('#7 "Which release?"')
    expect(planned?.text).not.toContain(BOT_UNANSWERED_QUESTION_NOTE)
    expect(planned?.text).not.toContain('Item 12 is In progress')
    expect(recentChats).not.toHaveBeenCalled()
    expect(activeWork).not.toHaveBeenCalled()
    expect(routeIdleItems).not.toHaveBeenCalled()
    planned?.given(TAKEN)

    const launched = await context.launchUpdate?.('home', run)
    expect(launched).toBeNull()
    expect(activeWork).not.toHaveBeenCalled()
    expect(routeIdleItems).not.toHaveBeenCalled()

    const teammateAuto = await context.plan('teammate', run)
    expect(teammateAuto?.text).toContain('Messages here are from "Kim"')
    expect(teammateAuto?.text).not.toContain('your live work now')
    expect(activeWork).not.toHaveBeenCalled()

    const owner = await context.plan('home', botMessageBody('ship it'))
    expect(owner?.text).toContain('your other chats')
    expect(owner?.text).toContain('your live work now')
    expect(owner?.text).toContain('#7 "Which release?"')
    expect(owner?.text).toContain(BOT_UNANSWERED_QUESTION_NOTE)
    expect(owner?.text).toContain('Item 12 is In progress')
    expect(owner?.text).not.toContain('Updated project skills')
  }
)

it('preserves NOTHING_LIVE_KEY transition across an intervening automation turn', async () => {
  let live = true
  const notes = createBotTurnNotes({
    audience: () => ({ kind: 'owner' }),
    recentChats: async () => null,
    activeWork: async () =>
      live
        ? { text: 'your live work now:\n- #12 Ship fix', key: 'work-1' }
        : { text: 'Nothing is live now.', key: NOTHING_LIVE_KEY },
    endedTurns: async () => 0,
    bot: () => ({ shares: [] }),
    routeIdleItems: () => () => null
  })
  const context = createBotTurnContext(
    NULL_FS,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    notes.recentChats,
    notes.turnNote
  )
  context.launched('home', 'scout', 'scout', { soul: null, memory: null }, true, HELD_BOT_RULES)

  const firstOwner = await context.plan('home', botMessageBody('status'))
  expect(firstOwner?.text).toContain('your live work now')
  firstOwner?.given(TAKEN)

  live = false
  const automated = await context.plan(
    'home',
    botMessageBody('check', { automationRun: automationRunFixture('scheduled') })
  )
  expect(automated).toBeNull()

  const secondOwner = await context.plan('home', botMessageBody('next'))
  expect(secondOwner?.text).toContain('Nothing is live now.')
})

it('keeps other chats, live work, and idle item facts on Look-around openings', async () => {
  const notes = createBotTurnNotes({
    audience: () => ({ kind: 'owner' }),
    recentChats: async () => ({ text: 'your other chats:\n- Release check', key: 'recent-1' }),
    activeWork: async () => ({
      text: 'your live work now:\n- #12 Ship fix',
      key: 'work-1',
      idleLookItems: [
        { number: 12, title: 'Ship fix', chat: { id: 'home', kind: 'home', title: null } }
      ]
    }),
    endedTurns: async () => 0,
    bot: () => ({ shares: [] }),
    routeIdleItems: () => () => null,
    isLookOpening: (_botId, _sessionId, clientMessageId) => clientMessageId === 'look-1'
  })
  const context = createBotTurnContext(
    NULL_FS,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    notes.recentChats,
    notes.turnNote
  )
  context.launched('look', 'scout', 'scout', { soul: null, memory: null }, true, HELD_BOT_RULES)

  const look = await context.plan('look', botMessageBody('Look around'), undefined, 'look-1')
  expect(look?.text).toContain('your other chats')
  expect(look?.text).toContain('your live work now')
  expect(look?.text).toContain('Item 12 "Ship fix" is In progress with nothing running.')
})
