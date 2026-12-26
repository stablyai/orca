import { describe, expect, it } from 'vitest'
import type { HandlerContext } from '../dispatch/dispatch'
import type { ListedSuggestion } from '../../shared/rpc-contract/bots-look-around-params'
import { BOT_SUGGESTIONS_HANDLERS, matchSuggestion } from './bot-suggestions'

const listed = ['aaaa1111-x', 'aaaa2222-y', 'bbbb0000-z'].map((id): ListedSuggestion => ({
  id,
  botId: 'bot',
  botName: 'Bot',
  title: id,
  why: '',
  ask: '',
  createdAt: 0,
  status: 'open'
}))

describe('matchSuggestion', () => {
  it('dismisses only an exact id or a unique prefix of at least 4 characters', () => {
    expect(matchSuggestion(listed, 'aaaa2222-y')).toMatchObject({ id: 'aaaa2222-y' })
    expect(matchSuggestion(listed, 'bbbb')).toMatchObject({ id: 'bbbb0000-z' })
    expect(matchSuggestion(listed, 'aaaa')).toBe('ambiguous-prefix')
    expect(matchSuggestion(listed, 'bbb')).toBe('not-found')
    expect(matchSuggestion(listed, 'cccc')).toBe('not-found')
  })
})

describe('bot suggestions dismiss', () => {
  it('refuses an empty --bot instead of widening to every bot', async () => {
    const client = {
      call: async () => {
        throw new Error('no call expected')
      }
    }
    const flags = new Map([
      ['id', 'bbbb0000-z'],
      ['bot', '']
    ])
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only flags, client and json.
    const context = { flags, client, json: true } as unknown as HandlerContext
    await expect(BOT_SUGGESTIONS_HANDLERS['bot suggestions dismiss'](context)).rejects.toThrow(
      'Missing value for --bot'
    )
  })
})
