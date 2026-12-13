import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createFakeRpcClient } from '../../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { loadMobileDiffReviewDiff, type MobileReviewDiffInput } from './mobile-diff-review-loaders'

const refused = { ok: false, error: { code: 'internal_error', message: 'unreadable' } }
const read = vi.hoisted(() => ({
  request: vi.fn(),
  interpret: vi.fn(() => {
    throw new Error('unreadable')
  })
}))

vi.mock('./mobile-diff-review-operations', () => ({
  reviewBranchCompareRead: read,
  reviewBranchFileDiffRead: read,
  reviewCommitFileDiffRead: read,
  reviewFileDiffRead: read
}))

const client = createFakeRpcClient()

const deletedRow = (scope: MobileReviewDiffInput['scope']): MobileReviewDiffInput => ({
  itemKey: 'item',
  scope,
  filePath: 'gone.txt',
  oldPath: null,
  deleted: true,
  statusRevision: null,
  baseRef: 'main',
  baseOid: null,
  headOid: 'b'.repeat(40),
  mergeBase: 'a'.repeat(40),
  commitOid: 'b'.repeat(40),
  parentOid: 'a'.repeat(40),
  ignoreTrimWhitespace: false
})

describe('loadMobileDiffReviewDiff on a deleted row whose read was refused', () => {
  beforeEach(() => {
    read.request.mockResolvedValue(refused)
  })

  it.each(['commit', 'branch'] as const)('reports the failure for a %s diff', async (scope) => {
    await expect(loadMobileDiffReviewDiff(client, 'wt', deletedRow(scope))).rejects.toThrow()
  })

  it.each(['unstaged', 'staged'] as const)('still shows %s as deleted', async (scope) => {
    expect(await loadMobileDiffReviewDiff(client, 'wt', deletedRow(scope))).toEqual({
      kind: 'deleted',
      itemKey: 'item'
    })
  })
})
