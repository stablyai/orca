import type { GitDiffResult } from '../../../../shared/git/diff/git-diff-compare-types'
import {
  type GitRuntimeOptions,
  gitOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { gitReportedPath, literalPathspec } from '../git-pathspec'
import { buildBlobDiffResult, buildReadableBlobDiffResult } from '../diffs/diff-result'
import {
  blobConversion,
  type GitBlobReadResult,
  readComparedBlobAtOidPath,
  readDiffEntry,
  readGitBlobAtIndexPath,
  readGitBlobAtOidPath,
  UnreadableGitBlobError,
  type GitDiffReadOptions
} from '../diffs/git-blob-read'
import { readWorktreeFile } from '../diffs/worktree-file-read'
import { resolveSubmoduleWorktreePath } from './submodule-paths'
import {
  readGitlinkOidFromIndexStrict,
  readWorkingSubmoduleHeadAtRoot,
  subprojectCommitText
} from './submodule-gitlink-oid'

/** A .gitmodules entry names the path, but a file or symlink can replace the gitlink on either side. */
export async function buildSubmodulePointerDiff(
  worktreePath: string,
  submodulePath: string,
  staged: boolean,
  compareAgainstHead: boolean,
  options: GitDiffReadOptions & { oldPath?: string }
): Promise<GitDiffResult> {
  const index = await readDiffEntry(worktreePath, undefined, submodulePath, options)
  const readSide = async (
    ref: 'HEAD' | 'index',
    path = submodulePath
  ): Promise<GitBlobReadResult> => {
    const entry = ref === 'HEAD' ? await readDiffEntry(worktreePath, ref, path, options) : index
    if (entry?.type === 'commit') {
      return { content: subprojectCommitText(entry.oid), isBinary: false, exists: true }
    }
    if (entry?.type !== 'blob') {
      return { content: '', isBinary: false, exists: false }
    }
    const conversion = blobConversion(worktreePath, path, options, staged ? 'textconv' : 'checkout')
    const blob = await (ref === 'HEAD'
      ? readGitBlobAtOidPath(worktreePath, ref, path, options, conversion)
      : readGitBlobAtIndexPath(worktreePath, path, options, conversion))
    if (blob.failed) {
      throw new UnreadableGitBlobError(path, entry.oid)
    }
    return blob
  }

  const left = await readSide(
    staged || compareAgainstHead ? 'HEAD' : 'index',
    staged ? options.oldPath : undefined
  )
  const right = staged
    ? await readSide('index')
    : await readSubmoduleWorkingSide(
        worktreePath,
        submodulePath,
        options,
        index?.type === 'commit' ? index.oid : ''
      )
  return buildReadableBlobDiffResult(
    left,
    right,
    submodulePath,
    options.maxContentBytes,
    compareAgainstHead
  )
}

/** A moved gitlink compares with the selected commit, or the current checkout for unstaged rows. */
export async function buildSubmoduleInnerDiff(
  submoduleWorktreePath: string,
  innerPath: string,
  fromOid: string,
  toOid: string,
  staged: boolean,
  options: GitDiffReadOptions & { oldPath?: string },
  compareAgainstHead: boolean
): Promise<GitDiffResult> {
  // The unstaged side is editable, so show the Git side as checkout would write it.
  const mode = staged ? 'textconv' : 'checkout'
  const conversion = blobConversion(submoduleWorktreePath, innerPath, options, mode)
  const readCommit = (oid: string, filePath: string): Promise<GitBlobReadResult> =>
    readComparedBlobAtOidPath(
      submoduleWorktreePath,
      oid,
      filePath,
      options,
      filePath === innerPath
        ? conversion
        : blobConversion(submoduleWorktreePath, filePath, options, mode)
    )
  if (!staged) {
    const left = await readCommit(fromOid, options.oldPath ?? innerPath)
    const working = await readSubmoduleWorkingSide(submoduleWorktreePath, innerPath, options)
    const isSparse =
      !working.exists &&
      !working.failed &&
      !working.isDirectory &&
      (await isSkipWorktreePath(submoduleWorktreePath, innerPath, options))
    const result = await buildReadableBlobDiffResult(
      left,
      isSparse ? await readCommit(toOid, innerPath) : working,
      innerPath,
      options.maxContentBytes,
      compareAgainstHead
    )
    if (isSparse && result.kind === 'text') {
      result.modifiedFromCommit = true
    }
    return result
  }
  const right = await readCommit(toOid, innerPath)
  // A rename staged only in the child is on neither side here; its source alone would look deleted.
  const left = await readCommit(fromOid, (right.exists && options.oldPath) || innerPath)
  return buildBlobDiffResult(
    left,
    right,
    innerPath,
    options.maxContentBytes,
    !right.exists && !right.failed
  )
}

/** Sparse checkout leaves these tracked files off disk, so their absence is not a deletion. */
async function isSkipWorktreePath(
  submoduleWorktreePath: string,
  innerPath: string,
  options: GitRuntimeOptions
): Promise<boolean> {
  const { stdout } = await gitExecFileAsync(
    ['ls-files', '-v', '-z', '--', literalPathspec(innerPath, submoduleWorktreePath, options)],
    gitOptionsForWorktree(submoduleWorktreePath, options)
  )
  const expectedPath = gitReportedPath(innerPath, submoduleWorktreePath, options)
  return /^s /i.test(stdout) && stdout.slice(2) === `${expectedPath}\0`
}

async function readSubmoduleWorkingSide(
  submoduleWorktreePath: string,
  innerPath: string,
  options: GitDiffReadOptions,
  knownIndexOid?: string
): Promise<GitBlobReadResult> {
  const working = await readWorktreeFile(submoduleWorktreePath, innerPath, options)
  if (!working.isDirectory) {
    return working
  }
  const indexOid =
    knownIndexOid ??
    (await readGitlinkOidFromIndexStrict(submoduleWorktreePath, innerPath, options))
  if (!indexOid) {
    return working
  }
  const nestedPath = resolveSubmoduleWorktreePath(submoduleWorktreePath, innerPath)
  const workingOid = await readWorkingSubmoduleHeadAtRoot(nestedPath, options)
  return {
    content: subprojectCommitText(workingOid || indexOid),
    isBinary: false,
    exists: true
  }
}
