import { describe, expect, it } from 'vitest'

import { getServeOptions } from './serve-options'

describe('getServeOptions json', () => {
  it.each([
    [[], false],
    [['--json'], true],
    [['--json=true'], true],
    [['--json=false'], false],
    [['--serve-json'], true],
    [['--serve-json=false'], false],
    [['--json', '--json=false'], false],
    [['--json=false', '--serve-json'], true],
    [['--json='], true],
    [['--json=0'], true],
    [['--serve-json=yes'], true]
  ])('reads %j as json %s', (flags, json) => {
    expect(getServeOptions(['orca', '--serve', ...flags]).json).toBe(json)
  })
})

describe('getServeOptions port parsing', () => {
  it.each([
    ['split flag', ['--serve-port', ' ']],
    ['inline flag', ['--serve-port=\t']]
  ])('rejects a whitespace-only port with a %s', (_, argv) => {
    expect(() => getServeOptions(argv)).toThrow()
  })

  it('distinguishes automatic port selection from an omitted port', () => {
    expect(getServeOptions(['--serve-port', '0']).wsPort).toBe(0)
    expect(getServeOptions([]).wsPort).toBeUndefined()
  })
})
