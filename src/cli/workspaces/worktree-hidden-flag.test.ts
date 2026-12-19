import { describe, expect, it } from 'vitest'
import { assertWorktreeHiddenApplied, getWorktreeHiddenFlags } from './worktree-hidden-flag'

const flags = (entries: [string, string | boolean][]): Map<string, string | boolean> =>
  new Map(entries)

describe('orca worktree set --hide/--unhide', () => {
  it('stamps a hide, clears it on --unhide, and sends nothing without either', () => {
    expect(getWorktreeHiddenFlags(flags([['hide', true]]), () => 42)).toEqual({ hiddenAt: 42 })
    expect(getWorktreeHiddenFlags(flags([['unhide', true]]))).toEqual({ hiddenAt: null })
    expect(getWorktreeHiddenFlags(flags([['comment', 'wip']]))).toEqual({})
  })

  it('refuses both flags together and a value on either', () => {
    expect(() =>
      getWorktreeHiddenFlags(
        flags([
          ['hide', true],
          ['unhide', true]
        ])
      )
    ).toThrow(/either --hide or --unhide/)
    expect(() => getWorktreeHiddenFlags(flags([['hide', 'yes']]))).toThrow(/--hide takes no value/)
  })

  it('reports a host that saved the rest but dropped the stamp', () => {
    expect(() => assertWorktreeHiddenApplied({ hiddenAt: 42 }, {})).toThrow(/Update Orca/)
    expect(() => assertWorktreeHiddenApplied({ hiddenAt: null }, { hiddenAt: 42 })).toThrow(
      /Update Orca/
    )
    expect(() => assertWorktreeHiddenApplied({ hiddenAt: 42 }, { hiddenAt: 42 })).not.toThrow()
    expect(() => assertWorktreeHiddenApplied({ hiddenAt: null }, {})).not.toThrow()
    expect(() => assertWorktreeHiddenApplied({}, {})).not.toThrow()
  })
})
