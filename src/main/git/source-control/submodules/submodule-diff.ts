import type { GitDiffResult } from '../../../../shared/git/diff/git-diff-compare-types'
import type { GitRuntimeOptions } from '../../command-runner/git-runtime-options'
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
  options: GitRuntimeOptions,
  // Default to the validated resolver to prevent submodule path escape.
  submoduleWorktreePath = resolveSubmoduleWorktreePath(worktreePath, submodulePath)
): Promise<GitDiffResult> {
  let leftOid = ''
  let rightOid = ''
  if (staged) {
    leftOid = await readGitlinkOidFromTree(worktreePath, 'HEAD', submodulePath, options)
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
  toOid: string | null,
  options: GitDiffReadOptions,
  compareAgainstHead: boolean
): Promise<GitDiffResult> {
  const conversion = blobConversion(
    submoduleWorktreePath,
    innerPath,
    options,
    // The unstaged side is editable, so show the Git side as checkout would write it.
    toOid === null ? 'checkout' : 'textconv'
  )
  const readCommit = (oid: string): Promise<GitBlobReadResult> =>
    readComparedBlobAtOidPath(submoduleWorktreePath, oid, innerPath, options, conversion)
  const left = await readCommit(fromOid)
  if (toOid === null) {
    return buildReadableBlobDiffResult(
      left,
      await readSubmoduleWorkingSide(submoduleWorktreePath, innerPath, options),
      innerPath,
      options.maxContentBytes,
      compareAgainstHead
    )
  }
  const right = await readCommit(toOid)
  return buildBlobDiffResult(
    left,
    right,
    innerPath,
    options.maxContentBytes,
    !right.exists && !right.failed
  )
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
