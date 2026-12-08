import { describe, expect, it } from 'vitest'
import { collectRetiredNamesFromLeafNames } from './worktree-retirement-discovery'

const retired = (leafNames: string[], leafPrefix: string): string[] =>
  [...collectRetiredNamesFromLeafNames(leafNames, leafPrefix)].sort()

describe('collectRetiredNamesFromLeafNames with a folder prefix', () => {
  it('keeps the generated name whether or not the leaf still carries the prefix', () => {
    expect(retired(['orca-otter', 'squid'], 'orca-')).toEqual(['otter', 'squid'])
    // Lowercasing `İ` adds a combining dot, so the prefix length must come from the unfolded text.
    expect(retired(['İ-otter'], 'İ-')).toEqual(['otter'])
    // Bucket candidates arrive unprefixed; a pool-name prefix must not cut `coral-2` down to `2`.
    expect(retired(['coral-2'], 'coral-')).toEqual(['coral-2'])
  })
})
