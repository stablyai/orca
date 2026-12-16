import type { GitDiffResult } from '../../../../shared/git/diff/git-diff-compare-types'
import { gitDiffEncodingKey } from '../../../../shared/git/diff/git-diff-encoding'
import { stableInFlightKey } from '../../../../shared/concurrency/in-flight-promise-dedupe'
import { gitReadOptionsForWorktree } from '../../command-runner/git-runtime-options'
import { gitExecFileAsyncBuffer } from '../../command-runner/git-exec-file'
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
import { gitReportedPath, literalPathspec } from '../git-pathspec'
import { MAX_GIT_SHOW_BYTES } from '../git-show-max-bytes'
import { findContainingSubmodule, listSubmodulePaths } from '../submodules/submodule-paths'
import { readWorkingGitlinkSide } from '../submodules/working-gitlink-side'

// More context than any diffable file has lines, so a single hunk carries each side whole.
const WHOLE_FILE_CONTEXT_LINES = 100_000_000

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
  if (againstWorkingTree && args.parentOid && !args.oldPath) {
    // `git diff <commit>` shows a textconv driver's text on both sides; the reader below shows raw bytes.
    const textconv = await readTextconvWorkingTreeDiff(
      worktreePath,
      args.parentOid,
      args.filePath,
      options
    )
    if (textconv) {
      return buildDiffResult(
        textconv.original,
        textconv.modified,
        false,
        false,
        args.filePath,
        false
      )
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
  const gitPath = gitReportedPath(args.filePath, worktreePath, options).replace(/\/+$/, '')
  const submodule = findContainingSubmodule(
    await listSubmodulePaths(worktreePath, options),
    gitPath
  )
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
  if (submodule && submodule !== gitPath && !leftBlob.exists) {
    throw new Error(`${args.filePath} is inside the submodule ${submodule}`)
  }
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
 * A symlink is read as Git stores it, because the comparison is read-only; a gitlink as the pointer
 * `git diff` reports.
 */
async function readWorkingTreeCommitSide(
  worktreePath: string,
  filePath: string,
  gitlink: string | null,
  options: GitDiffReadOptions
): Promise<GitBlobReadResult> {
  const side = await readWorkingTreeSide(worktreePath, filePath, options, true)
  return gitlink === null || side.exists || side.failed
    ? side
    : readWorkingGitlinkSide(worktreePath, gitlink, options)
}

/**
 * Both sides of a textconv path as `git diff <parentOid> -- <path>` prints them, or null where the path
 * has no textconv driver or Git gave no text to read back.
 */
async function readTextconvWorkingTreeDiff(
  worktreePath: string,
  parentOid: string,
  filePath: string,
  options: GitDiffReadOptions
): Promise<{ original: string; modified: string } | null> {
  const conversion = blobConversion(worktreePath, filePath, options)
  if (!(await conversion.hasDriver)) {
    return null
  }
  const left = await readComparedBlobAtOidPath(
    worktreePath,
    parentOid,
    filePath,
    options,
    conversion
  )
  if (!left.exists) {
    return null
  }
  const { stdout } = await gitExecFileAsyncBuffer(
    [
      'diff',
      '--no-color',
      '--no-ext-diff',
      '--textconv',
      '--no-renames',
      '--submodule=short',
      '--ignore-submodules=none',
      `--unified=${WHOLE_FILE_CONTEXT_LINES}`,
      parentOid,
      '--',
      literalPathspec(gitReportedPath(filePath, worktreePath, options), worktreePath, options)
    ],
    { ...gitReadOptionsForWorktree(worktreePath, options), maxBuffer: MAX_GIT_SHOW_BYTES }
  )
  const lines = stdout.toString('utf8').split('\n')
  const hunk = lines.findIndex((line) => line.startsWith('@@'))
  if (hunk === -1) {
    // No hunk means Git saw no text difference, unless it reported a binary one.
    return lines.every((line) => line === '')
      ? { original: left.content, modified: left.content }
      : null
  }
  let original = ''
  let modified = ''
  let previous = ' '
  for (const line of lines.slice(hunk + 1)) {
    if (line === '') {
      continue
    }
    if (line.startsWith('\\')) {
      // "\ No newline at end of file" follows the side that lacks it.
      if (previous !== '+') {
        original = original.slice(0, -1)
      }
      if (previous !== '-') {
        modified = modified.slice(0, -1)
      }
      continue
    }
    const marker = line[0]
    if (marker !== '+') {
      original += `${line.slice(1)}\n`
    }
    if (marker !== '-') {
      modified += `${line.slice(1)}\n`
    }
    previous = marker
  }
  return { original, modified }
}
