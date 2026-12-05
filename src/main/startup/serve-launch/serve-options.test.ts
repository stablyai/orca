import { describe, expect, it } from 'vitest'
import { getServeOptions } from './serve-options'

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
