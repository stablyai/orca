import type { GitDiffResult } from '../../../../shared/git/diff/git-diff-compare-types'
import { gitDiffEncodingKey } from '../../../../shared/git/diff/git-diff-encoding'
import { stableInFlightKey } from '../../../../shared/concurrency/in-flight-promise-dedupe'
import { gitRuntimeOptionsKey } from '../git-runtime-options-cache-key'
import { gitDiffReadDedupe } from '../git-read-cache-invalidation'
import { buildDiffResult } from '../diffs/diff-result'
import {
  blobConversion,
  readComparedBlobAtOidPath,
  type GitBlobReadResult,
  type GitDiffReadOptions
} from '../diffs/git-blob-read'
import { readWorkingTreeSide } from '../diffs/working-tree-side'
import { gitReportedPath } from '../git-pathspec'
import { readWorkingSubmoduleHead, subprojectCommitText } from '../submodules/submodule-gitlink-oid'
import {
  findContainingSubmodule,
  listSubmodulePaths,
  resolveSubmoduleWorktreePath
} from '../submodules/submodule-paths'

type CommitDiffArgs = {
  /** Null compares the working tree's file, for a review whose later side is the present. */
  commitOid: string | null
  parentOid?: string | null
  filePath: string
  oldPath?: string
}

export async function getCommitDiff(
  worktreePath: string,
  args: CommitDiffArgs,
  options: GitDiffReadOptions = {}
): Promise<GitDiffResult> {
  return gitDiffReadDedupe.run(
    stableInFlightKey([
      'commitDiff',
      worktreePath,
      args.commitOid,
      args.parentOid ?? null,
      args.filePath,
      args.oldPath ?? null,
      gitDiffEncodingKey(options),
      ...gitRuntimeOptionsKey(options)
    ]),
    () => loadCommitDiff(worktreePath, args, options)
  )
}

async function loadCommitDiff(
  worktreePath: string,
  args: CommitDiffArgs,
  options: GitDiffReadOptions
): Promise<GitDiffResult> {
  const leftPath = args.oldPath ?? args.filePath
  const againstWorkingTree = args.commitOid === null
  const conversion = blobConversion(
    worktreePath,
    args.filePath,
    options,
    // The working tree holds what checkout wrote, so its other side is shown the same way.
    againstWorkingTree ? 'checkout' : 'textconv'
  )
  const leftConversion =
    leftPath === args.filePath ? conversion : blobConversion(worktreePath, leftPath, options)
  // Read independent sides concurrently; root commits have no parent blob.
  const [leftBlob, rightBlob] = await Promise.all([
    args.parentOid
      ? readComparedBlobAtOidPath(worktreePath, args.parentOid, leftPath, options, leftConversion)
      : Promise.resolve<GitBlobReadResult>({ content: '', isBinary: false, exists: false }),
    args.commitOid === null
      ? readWorkingTreeCommitSide(worktreePath, args.filePath, options)
      : readComparedBlobAtOidPath(worktreePath, args.commitOid, args.filePath, options, conversion)
  ])
  // Why: a working file Git cannot read is a failed diff, never a deletion.
  if (againstWorkingTree && rightBlob.failed) {
    throw new Error(`Git could not read ${args.filePath} in the working tree`)
  }

  return buildDiffResult(
    leftBlob.content,
    rightBlob.content,
    leftBlob.isBinary,
    rightBlob.isBinary,
    args.filePath,
    leftBlob.tooLarge === true || rightBlob.tooLarge === true
  )
}

/**
 * The working tree's side of a commit comparison. Commit comparisons are read-only, so a symlink
 * compares as the link text Git stores. A gitlink's path is a directory, so its submodule HEAD is
 * the pointer text `git diff` shows instead of a deletion.
 */
async function readWorkingTreeCommitSide(
  worktreePath: string,
  filePath: string,
  options: GitDiffReadOptions
): Promise<GitBlobReadResult> {
  const side = await readWorkingTreeSide(worktreePath, filePath, options, true)
  if (side.exists || side.failed) {
    return side
  }
  const gitPath = gitReportedPath(filePath, worktreePath, options).replace(/\/+$/, '')
  const containing = findContainingSubmodule(
    await listSubmodulePaths(worktreePath, options),
    gitPath
  )
  if (containing !== gitPath) {
    return side
  }
  const oid = await readWorkingSubmoduleHead(
    resolveSubmoduleWorktreePath(worktreePath, containing),
    options
  )
  return oid ? { content: subprojectCommitText(oid), isBinary: false, exists: true } : side
}
