import { expect, it } from 'vitest'
import { botResultsDisplay } from '../../../shared/automation-bot-target'
import { AutomationBotTarget } from '../../../shared/rpc-contract/automation-bot-params'
import { storedItemBody } from './durable-rows/journal-storage-schema'

it('round-trips the owner DM as a legacy-readable label that cannot authorize delivery', () => {
  const bot = AutomationBotTarget.parse({ botId: 'bot', runsIn: 'new', resultsTo: 'owner' })
  const body = {
    kind: 'automation-saved',
    change: 'created',
    automation: {
      id: 'job',
      name: 'Job',
      enabled: true,
      nextRunAt: 1,
      updatedAt: 1,
      dtstart: 1,
      rrule: '',
      workspaceId: null,
      bot: { botId: 'bot' }
    },
    resultsTo: botResultsDisplay(bot.resultsTo)
  }
  const saved = storedItemBody.parse(JSON.parse(JSON.stringify(body)))
  expect(saved).toMatchObject({ resultsTo: { owner: true, label: 'your DM' } })
  expect(AutomationBotTarget.safeParse({ ...bot, resultsTo: body.resultsTo }).success).toBe(false)
})
