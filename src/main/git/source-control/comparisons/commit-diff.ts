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
  if (againstWorkingTree && !args.oldPath) {
    // `git diff <commit>` shows a textconv driver's text on both sides; the reader below shows raw bytes.
    const textconv = await readTextconvWorkingTreeDiff(
      worktreePath,
      args.parentOid ?? null,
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
  // Between two commits the trees alone decide what a path was, whatever the checkout holds now.
  if (againstWorkingTree && submodule && submodule !== gitPath && !leftBlob.exists) {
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
 * Both sides of a textconv path as Git prints them for a comparison with the working tree, or null
 * where the path has no textconv driver or the driver gave no text to read back.
 */
async function readTextconvWorkingTreeDiff(
  worktreePath: string,
  parentOid: string | null,
  filePath: string,
  options: GitDiffReadOptions
): Promise<{ original: string; modified: string } | null> {
  const conversion = blobConversion(worktreePath, filePath, options)
  if (!(await conversion.hasDriver)) {
    return null
  }
  const reportedPath = gitReportedPath(filePath, worktreePath, options)
  // The output is read back, so every setting that could change its shape is pinned.
  const pinned = [
    '-c',
    'diff.suppressBlankEmpty=false',
    'diff',
    '--no-color',
    '--no-ext-diff',
    '--textconv'
  ]
  let left: GitBlobReadResult = { content: '', isBinary: false, exists: false }
  let stdout: Buffer | null
  if (parentOid) {
    left = await readComparedBlobAtOidPath(worktreePath, parentOid, filePath, options, conversion)
  }
  const added = !(parentOid && left.exists)
  // A file the parent lacks has no tree to compare with. `--no-index` names files, not pathspecs.
  stdout = added
    ? await runTextconvDiff(
        [...pinned, '--no-index', '--', '/dev/null', reportedPath],
        worktreePath,
        options,
        1
      )
    : await runTextconvDiff(
        [
          ...pinned,
          '--no-renames',
          '--submodule=short',
          '--ignore-submodules=none',
          `--unified=${WHOLE_FILE_CONTEXT_LINES}`,
          parentOid,
          '--',
          literalPathspec(reportedPath, worktreePath, options)
        ],
        worktreePath,
        options
      )
  if (stdout === null) {
    return null
  }
  const lines = stdout.toString('utf8').split('\n')
  const hunk = lines.findIndex((line) => line.startsWith('@@'))
  if (hunk === -1) {
    // No hunk: an unchanged file, or something Git would not show as text. A missing or empty
    // new file also prints none, and the checkout reader shows that better.
    return !added && lines.every((line) => line === '')
      ? { original: left.content, modified: left.content }
      : null
  }
  let original = ''
  let modified = ''
  let previous = ' '
  const body = lines.slice(hunk + 1)
  for (const [index, line] of body.entries()) {
    // Only the split's trailing artifact is empty: a blank context line keeps its leading space.
    if (line === '' && index === body.length - 1) {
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

/**
 * A `git diff` whose text is parsed. `--no-index` reports a difference with exit 1, as a plain `diff`
 * does. Any other failure, a failing driver included, leaves the stored bytes to the checkout reader;
 * only a cancelled read still rejects.
 */
async function runTextconvDiff(
  args: string[],
  worktreePath: string,
  options: GitDiffReadOptions,
  differenceExitCode = 0
): Promise<Buffer | null> {
  try {
    return (
      await gitExecFileAsyncBuffer(args, {
        ...gitReadOptionsForWorktree(worktreePath, options),
        maxBuffer: MAX_GIT_SHOW_BYTES
      })
    ).stdout
  } catch (error) {
    if (options.signal?.aborted) {
      throw error
    }
    // The failed command's output travels on its error.
    return typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      error.code === differenceExitCode
      ? capturedOutput(error)
      : null
  }
}

function capturedOutput(error: object): Buffer | null {
  if (!('stdout' in error)) {
    return null
  }
  const output = error.stdout
  return Buffer.isBuffer(output)
    ? output
    : typeof output === 'string'
      ? Buffer.from(output, 'utf8')
      : null
}
