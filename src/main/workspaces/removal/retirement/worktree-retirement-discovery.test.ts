import { describe, expect, it } from 'vitest'
import {
  collectRetiredNamesFromLeafNames,
  extractBucketLeafCandidates
} from './worktree-retirement-discovery'

const retired = (leafNames: string[], leafPrefix: string): string[] =>
  [...collectRetiredNamesFromLeafNames(leafNames, leafPrefix)].sort()

describe('retired-name discovery with a folder prefix', () => {
  it('keeps the generated name whether or not the leaf still carries the prefix', () => {
    expect(retired(['orca-otter', 'squid'], 'orca-')).toEqual(['otter', 'squid'])
    // Lowercasing `İ` adds a combining dot; transcript cwds arrive already lowercased.
    expect(retired(['İ-otter', 'i\u0307-squid'], 'İ-')).toEqual(['otter', 'squid'])
    // Bucket candidates arrive unprefixed; a pool-name prefix must not cut `coral-2` down to `2`.
    expect(retired(['coral-2'], 'coral-')).toEqual(['coral-2'])
  })

  it('keeps a bucket from before the prefix whole when it starts with the prefix text', () => {
    const fromBuckets = (buckets: string[]): string[] =>
      retired(
        buckets.flatMap((bucket) =>
          extractBucketLeafCandidates(bucket, ['-users-me-dev'], ['coral-'])
        ),
        'coral-'
      )
    expect(fromBuckets(['-Users-me-dev-coral-2', '-Users-me-dev-coral-otter'])).toEqual(
      expect.arrayContaining(['coral-2', 'otter'])
    )
  })
})
