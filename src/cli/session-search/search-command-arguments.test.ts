import { describe, expect, it } from 'vitest'
import { parseSearchCommand } from './search-command-arguments'

describe('parseSearchCommand', () => {
  // A blank filter from an unset variable must fail, not widen the search to everything.
  it.each(['path', 'agent', 'scope', 'sort', 'since', 'cursor', 'limit'])(
    'rejects a blank --%s instead of dropping it',
    (flag) => {
      const flags = new Map<string, string | boolean>([
        ['query', 'x'],
        [flag, '']
      ])
      expect(() => parseSearchCommand(flags)).toThrow(`Missing value for --${flag}`)
    }
  )

  it('keeps non-blank filters', () => {
    const flags = new Map<string, string | boolean>([
      ['query', 'x'],
      ['path', '/tmp'],
      ['agent', 'codex'],
      ['scope', 'all'],
      ['limit', '5']
    ])
    expect(parseSearchCommand(flags)).toEqual({
      kind: 'search',
      request: {
        query: 'x',
        scope: 'all',
        limit: 5,
        filters: { agents: ['codex'], scopePaths: ['/tmp'] }
      }
    })
  })
})
