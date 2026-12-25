import { expect, it, onTestFinished, vi } from 'vitest'
import { OWNER_ACTS_FOR } from '../../../shared/bots/access/bot-acts-for'
import { loadBotSubsystems } from '../../runtime/construction/bot-subsystems-slot'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { botMessageBody } from '../bot-run-message-body'
import { createBotTurnContext } from '../bot-turn-context'
import { HELD_BOT_RULES, TAKEN } from '../bot-turn-rules.test-fixture'
import { unansweredQuestionNoteText } from '../bot-unanswered-question-note'

vi.mock('../bot-active-work-read', () => ({
  readBotActiveWork: async () => ({
    needsYou: [{ number: 7, key: 'event-1', chatId: 'home', line: '#7 "Which release?"' }]
  })
}))

it.each(['plan', 'launchUpdate'] as const)(
  '%s keeps Needs you prompts for the owner even when an automation takes a turn before the fifth',
  async (route) => {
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
    for (let i = 0; i < 4; i += 1) {
      const earlier = await context[route]?.('home', reply)
      expect(earlier?.text ?? '').not.toContain(unansweredQuestionNoteText())
      earlier?.given(TAKEN)
    }
    const fifth = await context[route]?.('home', reply)
    expect(fifth?.text).toContain(unansweredQuestionNoteText())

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
    expect(automated?.text ?? '').not.toContain(unansweredQuestionNoteText())
    expect(automated?.text ?? '').not.toContain('#7 "Which release?"')
    automated?.given(TAKEN)

    // Automation did not consume the fifth person turn, so the owner's turn still gets it once.
    const owner = await context.plan('home', reply)
    expect(owner?.text).toContain(unansweredQuestionNoteText())
    owner?.given(TAKEN)

    const sixth = await context.plan('home', reply)
    expect(sixth?.text ?? '').not.toContain(unansweredQuestionNoteText())
  }
)
