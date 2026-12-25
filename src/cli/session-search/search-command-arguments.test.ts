import { describe, expect, it } from 'vitest'
import { REPEATED_FLAG_SEPARATOR } from '../arguments/args'
import { parseSearchCommand } from './search-command-arguments'

describe('parseSearchCommand', () => {
  // An unset shell variable (`--cursor "$CURSOR"`) must fail rather than silently re-reading page 1
  // or widening the search to every agent, path, or time range.
  it.each([
    ['cursor', ''],
    ['cursor', '   '],
    ['limit', ''],
    ['agent', ''],
    ['agent', `claude${REPEATED_FLAG_SEPARATOR}`],
    ['path', ''],
    ['path', `/repo${REPEATED_FLAG_SEPARATOR}`],
    ['scope', ''],
    ['since', ''],
    ['sort', '']
  ] as const)('rejects a blank --%s (%j) instead of dropping it', (flag, value) => {
    const flags = new Map<string, string | boolean>([
      ['query', 'kernel panic'],
      [flag, value]
    ])

    expect(() => parseSearchCommand(flags)).toThrow(`Missing value for --${flag}`)
  })
})
