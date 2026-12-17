import type { GitDiffResult } from '../../../../shared/git/diff/git-diff-compare-types'
import { stableInFlightKey } from '../../../../shared/concurrency/in-flight-promise-dedupe'
import { gitDiffReadOptionsKey } from '../git-runtime-options-cache-key'
import { gitDiffReadDedupe } from '../git-read-cache-invalidation'
import { blobConversion } from '../diffs/blob-conversion'
import { buildBlobDiffResult } from '../diffs/diff-result'
import { readComparedBlobAtOidPath, type GitDiffReadOptions } from '../diffs/git-blob-read'

export async function getBranchDiff(
  worktreePath: string,
  args: {
    headOid: string
    mergeBase: string
    filePath: string
    oldPath?: string
  },
  options: GitDiffReadOptions = {}
): Promise<GitDiffResult> {
  return gitDiffReadDedupe.run(
    stableInFlightKey([
      'branchDiff',
      worktreePath,
      args.headOid,
      args.mergeBase,
      args.filePath,
      args.oldPath ?? null,
      ...gitDiffReadOptionsKey(args.filePath, options)
    ]),
    () => loadBranchDiff(worktreePath, args, options)
  )
}

async function loadBranchDiff(
  worktreePath: string,
  args: {
    headOid: string
    mergeBase: string
    filePath: string
    oldPath?: string
  },
  options: GitDiffReadOptions
): Promise<GitDiffResult> {
  const leftPath = args.oldPath ?? args.filePath
  const conversion = blobConversion(worktreePath, args.filePath, options)
  const leftConversion =
    leftPath === args.filePath ? conversion : blobConversion(worktreePath, leftPath, options)
  // Read independent blobs concurrently to avoid doubling diff latency.
  const [leftBlob, rightBlob] = await Promise.all([
    readComparedBlobAtOidPath(worktreePath, args.mergeBase, leftPath, options, leftConversion),
    readComparedBlobAtOidPath(worktreePath, args.headOid, args.filePath, options, conversion)
  ])

  return buildBlobDiffResult(leftBlob, rightBlob, args.filePath, options.maxContentBytes)
}
