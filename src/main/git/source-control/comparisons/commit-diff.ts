import type {
  GitCommitDiffArgs,
  GitDiffResult
} from '../../../../shared/git/diff/git-diff-compare-types'
import { stableInFlightKey } from '../../../../shared/concurrency/in-flight-promise-dedupe'
import { gitDiffReadOptionsKey } from '../git-runtime-options-cache-key'
import { gitDiffReadDedupe } from '../git-read-cache-invalidation'
import { buildBlobDiffResult } from '../diffs/diff-result'
import {
  blobConversion,
  readComparedBlobAtOidPath,
  type GitBlobReadResult,
  type GitDiffReadOptions
} from '../diffs/git-blob-read'
import { resolveNestedRepoPath } from '../nested-repo/resolve-nested-repo-path'

export async function getCommitDiff(
  worktreeRoot: string,
  args: GitCommitDiffArgs,
  options: GitDiffReadOptions = {}
): Promise<GitDiffResult> {
  const worktreePath = await resolveNestedRepoPath(worktreeRoot, args.repoSubpath, options)
  if (!worktreePath) {
    throw new Error('Access denied: repo path escapes the selected worktree')
  }
  return gitDiffReadDedupe.run(
    stableInFlightKey([
      'commitDiff',
      worktreePath,
      args.commitOid,
      args.parentOid ?? null,
      args.filePath,
      args.oldPath ?? null,
      ...gitDiffReadOptionsKey(args.filePath, options)
    ]),
    () => loadCommitDiff(worktreePath, args, options)
  )
}

async function loadCommitDiff(
  worktreePath: string,
  args: GitCommitDiffArgs,
  options: GitDiffReadOptions
): Promise<GitDiffResult> {
  const leftPath = args.oldPath ?? args.filePath
  const conversion = blobConversion(worktreePath, args.filePath, options)
  const leftConversion =
    leftPath === args.filePath ? conversion : blobConversion(worktreePath, leftPath, options)
  // Read independent blobs concurrently; root commits have no parent blob.
  const [leftBlob, rightBlob] = await Promise.all([
    args.parentOid
      ? readComparedBlobAtOidPath(worktreePath, args.parentOid, leftPath, options, leftConversion)
      : Promise.resolve<GitBlobReadResult>({ content: '', isBinary: false, exists: false }),
    readComparedBlobAtOidPath(worktreePath, args.commitOid, args.filePath, options, conversion)
  ])

  return buildBlobDiffResult(leftBlob, rightBlob, args.filePath, options.maxContentBytes)
}
