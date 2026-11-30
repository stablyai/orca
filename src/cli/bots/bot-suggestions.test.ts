import { describe, expect, it } from 'vitest'
import type { ListedSuggestion } from '../../shared/rpc-contract/bots-look-around-params'
import { matchSuggestion } from './bot-suggestions'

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
