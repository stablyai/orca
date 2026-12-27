import type { GitDiffResult } from '../../../../shared/git/diff/git-diff-compare-types'
import {
  type GitRuntimeOptions,
  gitOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { gitReportedPath, literalPathspec } from '../git-pathspec'
import {
  buildBlobDiffResult,
  buildDiffResult,
  buildReadableBlobDiffResult
} from '../diffs/diff-result'
import {
  blobConversion,
  type GitBlobReadResult,
  readComparedBlobAtOidPath,
  type GitDiffReadOptions
} from '../diffs/git-blob-read'
import { readWorktreeFile } from '../diffs/worktree-file-read'
import { resolveSubmoduleWorktreePath } from './submodule-paths'
import {
  readGitlinkOidFromIndex,
  readGitlinkOidFromIndexStrict,
  readGitlinkOidFromTree,
  readWorkingSubmoduleHead,
  readWorkingSubmoduleHeadAtRoot,
  subprojectCommitText
} from './submodule-gitlink-oid'

/** Feed gitlink OIDs to the text differ as Subproject commit lines. */
export async function buildSubmodulePointerDiff(
  worktreePath: string,
  submodulePath: string,
  staged: boolean,
  compareAgainstHead: boolean,
  options: GitRuntimeOptions & { oldPath?: string },
  // Default to the validated resolver to prevent submodule path escape.
  submoduleWorktreePath = resolveSubmoduleWorktreePath(worktreePath, submodulePath)
): Promise<GitDiffResult> {
  let leftOid = ''
  let rightOid = ''
  if (staged) {
    leftOid = await readGitlinkOidFromTree(
      worktreePath,
      'HEAD',
      options.oldPath ?? submodulePath,
      options
    )
    rightOid = await readGitlinkOidFromIndex(worktreePath, submodulePath, options)
  } else if (compareAgainstHead) {
    leftOid = await readGitlinkOidFromTree(worktreePath, 'HEAD', submodulePath, options)
    rightOid = await readWorkingSubmoduleHead(submoduleWorktreePath, options)
  } else {
    leftOid =
      (await readGitlinkOidFromIndex(worktreePath, submodulePath, options)) ||
      (await readGitlinkOidFromTree(worktreePath, 'HEAD', submodulePath, options))
    rightOid = await readWorkingSubmoduleHead(submoduleWorktreePath, options)
  }
  return buildDiffResult(
    leftOid ? subprojectCommitText(leftOid) : '',
    rightOid ? subprojectCommitText(rightOid) : '',
    false,
    false,
    submodulePath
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
  const leftPath = options.oldPath ?? innerPath
  const conversion = blobConversion(submoduleWorktreePath, leftPath, options, mode)
  const readCommit = (oid: string, filePath: string): Promise<GitBlobReadResult> =>
    readComparedBlobAtOidPath(
      submoduleWorktreePath,
      oid,
      filePath,
      options,
      filePath === leftPath
        ? conversion
        : blobConversion(submoduleWorktreePath, filePath, options, mode)
    )
  const source = await readCommit(fromOid, leftPath)
  // An open tab outlives its rename: once the parent records it, only the new name exists.
  const left =
    source.exists || leftPath === innerPath ? source : await readCommit(fromOid, innerPath)
  if (!staged) {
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
  options: GitDiffReadOptions
): Promise<GitBlobReadResult> {
  const working = await readWorktreeFile(submoduleWorktreePath, innerPath, options)
  if (!working.isDirectory) {
    return working
  }
  const indexOid = await readGitlinkOidFromIndexStrict(submoduleWorktreePath, innerPath, options)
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
