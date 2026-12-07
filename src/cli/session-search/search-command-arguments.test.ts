import { describe, expect, it } from 'vitest'
import { parseArgs } from '../arguments/args'
import { parseSearchCommand } from './search-command-arguments'

describe('parseSearchCommand pagination', () => {
  const parse = (...args: string[]) =>
    parseSearchCommand(parseArgs(['search', '--query', 'invoices', ...args], [['search']]).flags)

  it('distinguishes omitted and empty cursors while preserving continuation tokens', () => {
    expect(parse()).toEqual({
      kind: 'search',
      request: { query: 'invoices' }
    })
    expect(parse('--cursor', 'opaque-page-token')).toEqual({
      kind: 'search',
      request: { query: 'invoices', cursor: 'opaque-page-token' }
    })
    for (const args of [['--cursor='], ['--cursor', '']]) {
      expect(() => parse(...args)).toThrow(expect.objectContaining({ code: 'invalid_argument' }))
    }
  })
})
