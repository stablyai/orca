import { describe, expect, it } from 'vitest'
import { RuntimeClientError } from '../runtime/connection/types'
import type { AutomationBotTarget } from '#shared/automation-bot-target'
import { editedBotTarget, getBotAgentSetupEdit } from './automation-bot-create'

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

describe('getBotAgentSetupEdit', () => {
  it('returns undefined when no agent setup flags are passed', () => {
    expect(getBotAgentSetupEdit(new Map())).toBeUndefined()
  })

  it.each([
    ['agent', ''],
    ['agent', '   '],
    ['model', ''],
    ['model', '   '],
    ['effort', ''],
    ['effort', '   ']
  ])('rejects a blank --%s flag (%j)', (flag, value) => {
    const flags = new Map<string, string | boolean>([[flag, value]])
    expect(() => getBotAgentSetupEdit(flags)).toThrow(RuntimeClientError)
    expect(() => getBotAgentSetupEdit(flags)).toThrow(`Missing value for --${flag}`)
  })

  it('rejects --agent bot paired with a blank --model or --effort', () => {
    const withBlankModel = new Map<string, string | boolean>([
      ['agent', 'bot'],
      ['model', '']
    ])
    const withBlankEffort = new Map<string, string | boolean>([
      ['agent', 'bot'],
      ['effort', '   ']
    ])
    expect(() => getBotAgentSetupEdit(withBlankModel)).toThrow('Missing value for --model')
    expect(() => getBotAgentSetupEdit(withBlankEffort)).toThrow('Missing value for --effort')
  })

  it('returns a clear edit for --agent bot when model and effort are omitted', () => {
    expect(getBotAgentSetupEdit(new Map([['agent', 'bot']]))).toEqual({ kind: 'clear' })
  })

  it('keeps trimmed --agent, --model, and --effort values', () => {
    const flags = new Map<string, string | boolean>([
      ['agent', ' codex '],
      ['model', ' gpt-5.4 '],
      ['effort', ' high ']
    ])
    expect(getBotAgentSetupEdit(flags)).toEqual({
      kind: 'set',
      agent: 'codex',
      model: 'gpt-5.4',
      effort: 'high'
    })
  })
})
