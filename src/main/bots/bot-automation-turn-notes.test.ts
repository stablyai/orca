import { expect, it, onTestFinished, vi } from 'vitest'
import { OWNER_ACTS_FOR } from '../../shared/bots/bot-acts-for'
import { loadBotSubsystems } from '../runtime/construction/bot-subsystems-slot'
import { OrcaRuntimeService } from '../runtime/orca-runtime'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { botMessageBody } from './bot-run-message-body'
import { createBotTurnContext } from './bot-turn-context'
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
    await loadBotSubsystems()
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
    context.launched(
      'home',
      'scout',
      'scout',
      { soul: null, memory: null },
      true,
      HELD_BOT_RULES,
      false
    )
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
