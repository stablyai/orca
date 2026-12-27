import { expect, it } from 'vitest'
import type { MobileDiffReviewFileState } from '../../../../shared/file-review/diff-comment-types'
import { mergeWorktreeMetaForWrite } from './worktree-meta-write-normalization'

const first: MobileDiffReviewFileState = {
  key: 'staged:api.ts',
  filePath: 'api.ts',
  scope: 'staged',
  reviewedAt: 2,
  reviewDiffIdentity: 'api-revision'
}
const second: MobileDiffReviewFileState = {
  key: 'staged:client.ts',
  filePath: 'client.ts',
  scope: 'staged',
  reviewedAt: 3,
  reviewDiffIdentity: 'client-revision'
}

it('keeps the other phone’s marks when saving from an older review', () => {
  const saved = mergeWorktreeMetaForWrite(undefined, {
    mobileDiffReview: { version: 1, files: { [first.key]: first } }
  })
  const merged = mergeWorktreeMetaForWrite(saved, {
    mobileDiffReview: { version: 1, files: { [second.key]: second } },
    mobileDiffReviewFileKey: second.key
  })

  expect(merged.mobileDiffReview?.files).toEqual({
    'staged:api.ts': first,
    'staged:client.ts': second
  })
  expect(merged).not.toHaveProperty('mobileDiffReviewFileKey')

  const cleared = mergeWorktreeMetaForWrite(merged, {
    mobileDiffReview: {
      version: 1,
      files: {
        [first.key]: { ...first, reviewedAt: undefined, reviewDiffIdentity: undefined }
      }
    },
    mobileDiffReviewFileKey: first.key
  })
  const stale = mergeWorktreeMetaForWrite(cleared, {
    mobileDiffReview: { version: 1, files: { [first.key]: first, [second.key]: second } },
    mobileDiffReviewFileKey: second.key
  })

  expect(stale.mobileDiffReview?.files['staged:api.ts']?.reviewedAt).toBeUndefined()
  expect(stale.mobileDiffReview?.files['staged:client.ts']?.reviewedAt).toBe(3)
})
