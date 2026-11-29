import { describe, expect, it } from 'vitest'
import { toggleArtifactRange } from './use-artifact-list-selection'

const VISIBLE = ['a', 'b', 'c', 'd', 'e'] as const
const sorted = (slugs: ReadonlySet<string>): string[] => [...slugs].sort()

describe('toggleArtifactRange', () => {
  it('checks every visible row between the anchor and the target, in either direction', () => {
    expect(sorted(toggleArtifactRange(new Set(['b']), VISIBLE, 'b', 'd'))).toEqual(['b', 'c', 'd'])
    expect(sorted(toggleArtifactRange(new Set(['d']), VISIBLE, 'd', 'b'))).toEqual(['b', 'c', 'd'])
  })

  it('unchecks the range when the target row was already checked', () => {
    expect(sorted(toggleArtifactRange(new Set(VISIBLE), VISIBLE, 'b', 'd'))).toEqual(['a', 'e'])
  })

  it('flips only the target without an anchor, or when the anchor is no longer visible', () => {
    expect(sorted(toggleArtifactRange(new Set(), VISIBLE, null, 'c'))).toEqual(['c'])
    expect(sorted(toggleArtifactRange(new Set(), VISIBLE, 'gone', 'c'))).toEqual(['c'])
  })
})
