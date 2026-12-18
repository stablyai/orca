import type { GitDiffResult } from '../../../../shared/git/diff/git-diff-compare-types'
import { stableInFlightKey } from '../../../../shared/concurrency/in-flight-promise-dedupe'
import { gitDiffReadOptionsKey } from '../git-runtime-options-cache-key'
import { gitDiffReadDedupe } from '../git-read-cache-invalidation'
import { buildBlobDiffResult } from '../diffs/diff-result'
import { blobConversion } from '../diffs/blob-conversion'
import {
  readComparedBlobAtOidPath,
  type GitBlobReadResult,
  type GitDiffReadOptions
} from '../diffs/git-blob-read'
import { findTextconvDriver } from '../diffs/textconv-driver'
import { readTextconvWorkingTreeFile } from '../diffs/textconv-working-tree-file'
import { readWorkingTreeSide } from '../diffs/working-tree-side'
import { gitReportedPath } from '../git-pathspec'
import { readGitlinkOidFromIndex } from '../submodules/submodule-gitlink-oid'
import { findContainingSubmodule, listSubmodulePaths } from '../submodules/submodule-paths'
import { readWorkingGitlinkSide } from '../submodules/working-gitlink-side'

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
  // Why: the working tree changes under a read, so a forced reload must not join one that began earlier.
  if (args.commitOid === null) {
    return loadCommitDiff(worktreePath, args, options)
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
  args: CommitDiffArgs,
  options: GitDiffReadOptions
): Promise<GitDiffResult> {
  const leftPath = args.oldPath ?? args.filePath
  const againstWorkingTree = args.commitOid === null
  const gitPath = gitReportedPath(args.filePath, worktreePath, options).replace(/\/+$/, '')
  const submodule = findContainingSubmodule(
    await listSubmodulePaths(worktreePath, options),
    gitPath
  )
  // Why: a submodule keeps its files in its own checkpoints, so a driver of the enclosing tree reads none.
  if (againstWorkingTree && !args.oldPath && (!submodule || submodule === gitPath)) {
    const converted = await readConvertedWorkingTreeDiff(worktreePath, args, options)
    if (converted) {
      return converted
    }
  }
  const conversion = blobConversion(
    worktreePath,
    args.filePath,
    options,
    againstWorkingTree ? 'checkout' : 'textconv'
  )
  const leftConversion =
    leftPath === args.filePath
      ? conversion
      : blobConversion(worktreePath, leftPath, options, conversion.mode)
  // Read independent sides concurrently; root commits have no parent blob.
  const [leftBlob, rightBlob] = await Promise.all([
    args.parentOid
      ? readComparedBlobAtOidPath(worktreePath, args.parentOid, leftPath, options, leftConversion)
      : Promise.resolve<GitBlobReadResult>({ content: '', isBinary: false, exists: false }),
    args.commitOid === null
      ? readWorkingTreeCommitSide(
          worktreePath,
          args.filePath,
          submodule === gitPath ? gitPath : null,
          options
        )
      : readComparedBlobAtOidPath(worktreePath, args.commitOid, args.filePath, options, conversion)
  ])
  // Why: a submodule keeps its files in its own checkpoints, so the enclosing tree holds none to compare.
  // Between two commits the trees alone decide what a path was, whatever the checkout holds now.
  if (againstWorkingTree && submodule && submodule !== gitPath && !leftBlob.exists) {
    throw new Error(`${args.filePath} is inside the submodule ${submodule}`)
  }
  // Why: a working file Git cannot read is a failed diff, never a deletion.
  if (againstWorkingTree && rightBlob.failed) {
    throw new Error(`Git could not read ${args.filePath} in the working tree`)
  }

  return buildBlobDiffResult(leftBlob, rightBlob, args.filePath, options.maxContentBytes)
}

/**
 * A textconv driver's text on both sides, the way `git diff <commit>` shows it; the reader in
 * `loadCommitDiff` shows stored bytes. Null when a side could not be converted, which leaves both to it.
 */
async function readConvertedWorkingTreeDiff(
  worktreePath: string,
  args: CommitDiffArgs,
  options: GitDiffReadOptions
): Promise<GitDiffResult | null> {
  const driver = await findTextconvDriver(worktreePath, args.filePath, options)
  if (!driver) {
    return null
  }
  const right = await readTextconvWorkingTreeFile(worktreePath, args.filePath, driver, options)
  if (!right) {
    return null
  }
  const left = args.parentOid
    ? await readComparedBlobAtOidPath(worktreePath, args.parentOid, args.filePath, options, {
        mode: 'textconv',
        hasDriver: Promise.resolve(true),
        cacheable: Promise.resolve(false)
      })
    : { content: '', isBinary: false, exists: false }
  if (left.conversionFailed) {
    return null
  }
  return buildBlobDiffResult(left, right, args.filePath, options.maxContentBytes)
}

/**
 * The working tree's side of a commit comparison: the file as Git stores a symlink, because the comparison
 * is read-only, or for a gitlink the pointer `git diff` reports.
 */
async function readWorkingTreeCommitSide(
  worktreePath: string,
  filePath: string,
  submodule: string | null,
  options: GitDiffReadOptions
): Promise<GitBlobReadResult> {
  const side = await readWorkingTreeSide(worktreePath, filePath, options, true)
  if (submodule !== null) {
    return side.exists || side.failed
      ? side
      : readWorkingGitlinkSide(worktreePath, submodule, options)
  }
  // Why: the index is asked only where no file lies; a gitlink stays there after `.gitmodules` is gone,
  // and its directory reads as absent.
  if (
    side.exists ||
    side.failed ||
    (await readGitlinkOidFromIndex(worktreePath, filePath, options)) === ''
  ) {
    return side
  }
  return readWorkingGitlinkSide(worktreePath, filePath, options)
}
