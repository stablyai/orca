import { describe, expect, it } from 'vitest'
import { applyBotAgentSetupEdit, getBotTargetEditFlags } from './automation-bot-create'

describe('applyBotAgentSetupEdit', () => {
  it('refuses a Pi model without its provider, which Pi chats cannot select', () => {
    for (const [base, edit] of [
      [{ agent: 'pi' }, { kind: 'set', model: 'gpt-6.2-sol' }],
      [{ agent: 'claude' }, { kind: 'set', agent: 'pi', model: 'gpt-6.2-sol' }],
      [
        { agent: 'pi', launch: { model: 'gpt-6.2-sol' } },
        { kind: 'set', effort: 'high' }
      ]
    ] as const) {
      expect(() => applyBotAgentSetupEdit(base, edit)).toThrow(/provider\/id/)
    }
    expect(
      applyBotAgentSetupEdit({ agent: 'pi' }, { kind: 'set', model: 'openai-codex/gpt-6.2-sol' })
    ).toEqual({ agent: 'pi', launch: { model: 'openai-codex/gpt-6.2-sol' } })
  })
})

describe('--results-to discord:', () => {
  it('sends a channel link for the host to check', () => {
    const flags = new Map<string, string | boolean>([
      ['results-to', 'discord:https://discord.com/channels/111/222']
    ])
    expect(getBotTargetEditFlags(flags)).toEqual({
      resultsTo: { discordChannel: 'https://discord.com/channels/111/222' }
    })
  })

  it('refuses one with no channel', () => {
    expect(() => getBotTargetEditFlags(new Map([['results-to', 'discord:']]))).toThrow(
      'discord:<channel link>'
    )
  })
})
