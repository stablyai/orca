import { expect, it } from 'vitest'
import type { MobileDiffReviewState } from '../../../../shared/file-review/diff-comment-types'
import { mergeWorktreeMetaForWrite } from './worktree-meta-write-normalization'

function reviewState(
  ...entries: [key: string, reviewedAt: number | undefined][]
): MobileDiffReviewState {
  return {
    version: 1,
    files: Object.fromEntries(
      entries.map(([key, reviewedAt]) => [
        key,
        {
          key,
          filePath: `${key}.ts`,
          scope: 'unstaged' as const,
          ...(reviewedAt === undefined ? {} : { reviewedAt })
        }
      ])
    )
  }
}

it('a stale note-only save keeps the viewed mark another phone saved after that phone loaded', () => {
  const stored = mergeWorktreeMetaForWrite(undefined, {
    mobileDiffReview: reviewState(['a.ts', 100], ['b.ts', undefined])
  })
  // Phone B loaded before a.ts was marked and now saves a note plus its full review state.
  const saved = mergeWorktreeMetaForWrite(stored, {
    diffComments: [],
    mobileDiffReview: reviewState(['a.ts', undefined], ['b.ts', 200]),
    mobileDiffReviewBase: reviewState(['a.ts', undefined], ['b.ts', undefined])
  })

  expect(saved.mobileDiffReview?.files['a.ts']?.reviewedAt).toBe(100)
  expect(saved.mobileDiffReview?.files['b.ts']?.reviewedAt).toBe(200)
})

it('a save without a base snapshot still replaces the whole review state, and clearing a mark applies', () => {
  const stored = mergeWorktreeMetaForWrite(undefined, {
    mobileDiffReview: reviewState(['a.ts', 100], ['b.ts', 200])
  })
  const legacy = mergeWorktreeMetaForWrite(stored, {
    mobileDiffReview: reviewState(['b.ts', 200])
  })
  expect(legacy.mobileDiffReview?.files['a.ts']).toBeUndefined()

  const cleared = mergeWorktreeMetaForWrite(stored, {
    mobileDiffReview: reviewState(['a.ts', 100], ['b.ts', undefined]),
    mobileDiffReviewBase: reviewState(['a.ts', 100], ['b.ts', 200])
  })
  expect(cleared.mobileDiffReview?.files['b.ts']?.reviewedAt).toBeUndefined()
  expect(cleared.mobileDiffReview?.files['a.ts']?.reviewedAt).toBe(100)
})
