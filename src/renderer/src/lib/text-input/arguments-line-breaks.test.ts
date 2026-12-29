import { expect, it } from 'vitest'
import { joinArgumentLines } from './arguments-line-breaks'

it('drops a continuation marker on the first line of pasted arguments', () => {
  // Why: a marker at the very start was kept, so every launch got an extra ' ' argument.
  for (const marker of ['\\', '`', '^']) {
    const joined = joinArgumentLines(
      [marker, `  --verbose ${marker}`, '  --add-dir ../shared'].join('\n')
    )
    expect(joined.trim().split(/\s+/)).toEqual(['--verbose', '--add-dir', '../shared'])
  }
})
