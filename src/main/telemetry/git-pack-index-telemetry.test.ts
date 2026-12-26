import { beforeEach, expect, it, vi } from 'vitest'
import { gitPackIndexHeldLockSchema } from '../../shared/telemetry/schemas/telemetry-git-pack-index-event-schema'
import { track } from './client'
import { reportGitPackIndexHeldLock } from './git-pack-index-telemetry'

vi.mock('./client', () => ({ track: vi.fn(() => true) }))

beforeEach(() => vi.mocked(track).mockClear())

// The job retries every few minutes for hours, so a repeat per retry would flood PostHog.
it('sends each result once per clone, without naming the clone', () => {
  const attempt = {
    repoKey: '/Users/someone/secret/.git',
    enabled: true,
    outcome: 'blocked',
    blockedBy: 'older_packs',
    unindexedPacks: 6_916,
    lockAgeMs: 2 * 60 * 60_000,
    elapsedMs: 5
  } as const
  reportGitPackIndexHeldLock(attempt)
  reportGitPackIndexHeldLock({ ...attempt, unindexedPacks: 9_000 })
  reportGitPackIndexHeldLock({ ...attempt, outcome: 'written', blockedBy: undefined })
  const sent = vi.mocked(track).mock.calls.map(([, props]) => props)
  expect(sent).toEqual([
    {
      enabled: true,
      outcome: 'blocked',
      blocked_by: 'older_packs',
      unindexed_packs_bucket: '2048_8191',
      lock_age_bucket: '1h_6h'
    },
    {
      enabled: true,
      outcome: 'written',
      unindexed_packs_bucket: '2048_8191',
      lock_age_bucket: '1h_6h',
      elapsed_ms_bucket: 'lt_10s'
    }
  ])
  expect(sent.every((props) => gitPackIndexHeldLockSchema.safeParse(props).success)).toBe(true)
})
