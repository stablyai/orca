import { describe, expect, it } from 'vitest'
import { getOnceFlags } from './automation-once-flag'

describe('--once --by', () => {
  it('reads an offsetless time and date in the named timezone, keeping explicit offsets', () => {
    const flags = new Map<string, string | boolean>([
      ['once', true],
      ['timezone', 'Asia/Shanghai'],
      ['by', '2030-03-05T09:00']
    ])
    expect(getOnceFlags(flags)).toEqual({ by: Date.parse('2030-03-05T01:00:00Z') })

    flags.set('by', '2030-03-05')
    expect(getOnceFlags(flags)).toEqual({ by: Date.parse('2030-03-04T16:00:00Z') })

    flags.set('by', '2030-03-05T09:00:00+08:00')
    expect(getOnceFlags(flags)).toEqual({ by: Date.parse('2030-03-05T01:00:00Z') })
  })
})
