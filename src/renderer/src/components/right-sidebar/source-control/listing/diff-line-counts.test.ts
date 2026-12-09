import { describe, expect, it } from 'vitest'
import { translate } from '@/i18n/i18n'
import { formatDiffLineCountsLabel } from './diff-line-counts'

// #61100 acceptance: "12 additions, 3 deletions"; singular forms for 1; omit a zero count.
// Keep the expected strings hardcoded from the issue rather than derived from production code.
describe('formatDiffLineCountsLabel', () => {
  it.each([
    [0, 0, ''],
    [1, 0, '1 addition'],
    [0, 1, '1 deletion'],
    [12, 3, '12 additions, 3 deletions'],
    [1, 1, '1 addition, 1 deletion'],
    [1, 2, '1 addition, 2 deletions'],
    [2, 1, '2 additions, 1 deletion'],
    [2, 2, '2 additions, 2 deletions']
  ])('formats added=%i removed=%i as %j', (added, removed, expected) => {
    expect(formatDiffLineCountsLabel(added, removed, translate)).toBe(expected)
  })
})
