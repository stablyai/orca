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

it('rejects a whitespace-only Electron serve port', () => {
  expect(() => getServeOptions(['--serve-port', ' '])).toThrow(/Invalid --serve-port value/)
})
