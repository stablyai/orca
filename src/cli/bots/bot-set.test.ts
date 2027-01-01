import { describe, expect, it } from 'vitest'
import { RuntimeClientError } from '../runtime/connection/types'
import { parseBotSetSetupEdit } from './bot-set'

describe('parseBotSetSetupEdit', () => {
  it('refuses --all-bots when neither --code-work nor --questions is passed', () => {
    const withBotAndAgent = new Map<string, string | boolean>([
      ['all-bots', true],
      ['bot', 'ranger'],
      ['agent', 'claude']
    ])
    const withAgentOnly = new Map<string, string | boolean>([
      ['all-bots', true],
      ['agent', 'claude']
    ])
    const bareAllBots = new Map<string, string | boolean>([['all-bots', true]])

    for (const flags of [withBotAndAgent, withAgentOnly, bareAllBots]) {
      expect(() => parseBotSetSetupEdit(flags)).toThrow(RuntimeClientError)
      expect(() => parseBotSetSetupEdit(flags)).toThrow(
        '--all-bots only goes with --code-work or --questions.'
      )
    }
  })

  it('parses single-bot setup edits without --all-bots', () => {
    expect(
      parseBotSetSetupEdit(
        new Map<string, string | boolean>([
          ['bot', 'ranger'],
          ['agent', 'claude'],
          ['model', 'default'],
          ['effort', 'high']
        ])
      )
    ).toEqual({ agent: 'claude', model: null, effort: 'high' })
  })
})
