import { describe, expect, it } from 'vitest'
import { parseDarwinVmStatAvailableBytes } from './machine-health'

describe('parseDarwinVmStatAvailableBytes', () => {
  it('sums free, inactive, speculative, and purgeable pages using reported page size', () => {
    const sample = [
      'Mach Virtual Memory Statistics: (page size of 16384 bytes)',
      'Pages free:                               67925.',
      'Pages active:                            362957.',
      'Pages inactive:                          365847.',
      'Pages speculative:                        10052.',
      'Pages throttled:                              0.',
      'Pages wired down:                        164552.',
      'Pages purgeable:                           7285.'
    ].join('\n')

    const bytes = parseDarwinVmStatAvailableBytes(sample)
    expect(bytes).toBe((67925 + 365847 + 10052 + 7285) * 16384)
  })

  it('returns null when output has no recognized page counters', () => {
    expect(parseDarwinVmStatAvailableBytes('unexpected output')).toBeNull()
  })
})
