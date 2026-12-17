import type { GitDiffResult } from '../../../../shared/git/diff/git-diff-compare-types'
import { gitDiffEncodingKey } from '../../../../shared/git/diff/git-diff-encoding'
import { stableInFlightKey } from '../../../../shared/concurrency/in-flight-promise-dedupe'
import { gitRuntimeOptionsKey } from '../git-runtime-options-cache-key'
import { gitDiffReadDedupe } from '../git-read-cache-invalidation'
import { blobConversion } from '../diffs/blob-conversion'
import { buildDiffResult } from '../diffs/diff-result'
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
      gitDiffEncodingKey(options),
      ...gitRuntimeOptionsKey(options)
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

  return buildDiffResult(
    leftBlob.content,
    rightBlob.content,
    leftBlob.isBinary,
    rightBlob.isBinary,
    args.filePath,
    leftBlob.tooLarge === true || rightBlob.tooLarge === true
  )
}
