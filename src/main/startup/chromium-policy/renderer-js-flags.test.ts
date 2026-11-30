import { describe, expect, it, vi } from 'vitest'

// Chromium's switch map keeps the first value when a switch is appended again; only removeSwitch clears it.
const switches = new Map<string, string>()
vi.mock('electron', () => ({
  app: {
    commandLine: {
      getSwitchValue: (name: string) => switches.get(name) ?? '',
      appendSwitch: (name: string, value = '') => {
        if (!switches.has(name)) {
          switches.set(name, value)
        }
      },
      removeSwitch: (name: string) => switches.delete(name)
    }
  }
}))

import { jsFlagsSet } from './renderer-js-flags'
import { enableRendererHeapHeadroom } from './renderer-heap-headroom'
import { enableBaselineCodeFlushing } from './baseline-code-flushing'

describe('renderer js-flags', () => {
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

  it("keeps the user's flags, the heap ceiling and baseline flushing in the one switch renderers receive", () => {
    switches.clear()
    switches.set('js-flags', '--expose-gc')
    enableRendererHeapHeadroom({ totalMemoryBytes: 16 * 1024 ** 3, env: {} })
    enableBaselineCodeFlushing({})
    expect(switches.get('js-flags')).toBe(
      '--expose-gc --max-old-space-size=4096 --flush-baseline-code'
    )
  })
})
