import { expect, it } from 'vitest'
import type { AutomationBotTarget } from '../../shared/automations/automation-definition'
import { captureAutomationRunMessage } from './automation-run-message-capture'

const PROMPT = 'Check the build.'
const IN_CHAT: AutomationBotTarget = { botId: 'b-1', runsIn: 'chat', resultsTo: 'chat' }

function sharesTurn(bot: AutomationBotTarget): true | undefined {
  return captureAutomationRunMessage(
    {
      id: 'a-1',
      name: 'Morning check',
      enabled: true,
      nextRunAt: 0,
      updatedAt: 0,
      dtstart: 0,
      rrule: '',
      workspaceId: null,
      prompt: PROMPT,
      bot
    },
    { id: 'r-1', trigger: 'scheduled', scheduledFor: 0 },
    PROMPT,
    null
  )?.sharesTurn
}

// A shared turn's reply is never posted as the run's result, so a wrong mark loses that result.
it('lets a run share a turn only when its answer goes nowhere but its own chat', () => {
  expect(sharesTurn(IN_CHAT)).toBe(true)
  expect(sharesTurn({ ...IN_CHAT, resultsTo: 'none' })).toBe(true)
  expect(sharesTurn({ ...IN_CHAT, chat: { sessionId: 's-1', homeIfGone: true } })).toBe(true)

  const attributed: AutomationBotTarget[] = [
    { ...IN_CHAT, runsIn: 'new' },
    { ...IN_CHAT, resultsTo: 'owner' },
    { ...IN_CHAT, resultsTo: 'thread' },
    { ...IN_CHAT, resultsTo: { channel: 'C0EXAMPLE' } },
    { ...IN_CHAT, resultsTo: { linearIssue: 'ENG-1' } },
    { ...IN_CHAT, chat: { sessionId: 's-1', toConversation: true } },
    { ...IN_CHAT, chat: { sessionId: 'bot-group-member-1' } }
  ]
  expect(attributed.map(sharesTurn)).toEqual(attributed.map(() => undefined))
})
