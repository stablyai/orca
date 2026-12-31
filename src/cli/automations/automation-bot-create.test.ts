import { expect, it } from 'vitest'
import type { AutomationBotTarget } from '#shared/automation-bot-target'
import { editedBotTarget } from './automation-bot-create'

const ownAgent: AutomationBotTarget = {
  botId: 'bot-1',
  runsIn: 'new',
  resultsTo: 'chat',
  agentSetup: { agent: 'codex' },
  useBotFallback: true
}
const botAgent: AutomationBotTarget = { botId: 'bot-1', runsIn: 'new', resultsTo: 'chat' }

it.each([true, false])(
  'refuses --bot-fallback %s on a run that follows the bot, which would keep moving anyway',
  (useBotFallback) => {
    expect(() => editedBotTarget({ bot: botAgent }, { useBotFallback })).toThrow(/--bot-fallback/)
  }
)

it('clears the saved opt-in with the own agent it belongs to', () => {
  expect(editedBotTarget({ bot: ownAgent }, {}, { kind: 'clear' })).toEqual(botAgent)
})
