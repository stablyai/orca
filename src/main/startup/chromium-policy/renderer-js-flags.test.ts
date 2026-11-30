import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { commandLine: {} } }))

import { jsFlagsSet } from './renderer-js-flags'

describe('jsFlagsSet', () => {
  it('finds a flag or its negation in every spelling V8 accepts, and only whole flag names', () => {
    for (const value of [
      '--flush-baseline-code',
      '--flush_baseline_code',
      '--no_flush_baseline_code',
      '--max-old-space-size=4096 --no-flush-baseline-code',
      '-flush-baseline-code',
      '--noflush-baseline-code',
      '--noflush_baseline_code',
      '--expose-gc,--no-flush-baseline-code'
    ]) {
      expect(jsFlagsSet(value, 'flush-baseline-code')).toBe(true)
    }
    expect(jsFlagsSet('--flush-bytecode --expose-gc', 'flush-baseline-code')).toBe(false)
    expect(jsFlagsSet('--max_old_space_size=2048', 'max-old-space-size')).toBe(true)
    expect(jsFlagsSet('--expose-gc,--max-old-space-size=1024', 'max-old-space-size')).toBe(true)
    expect(jsFlagsSet('--max-old-space-size-limit=1', 'max-old-space-size')).toBe(false)
  })
})
