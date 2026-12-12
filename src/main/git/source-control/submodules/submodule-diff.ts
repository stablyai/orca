import { join } from 'node:path'
import type { GitDiffResult } from '../../../../shared/git/diff/git-diff-compare-types'
import { resolveWorktreeHostPath } from '../../../../shared/git/metadata/git-metadata-path'
import type { GitRuntimeOptions } from '../../command-runner/git-runtime-options'
import { buildDiffResult } from '../diffs/diff-result'
import {
  blobConversion,
  type GitBlobReadResult,
  readComparedBlobAtOidPath,
  readWorkingTreeFile,
  type GitDiffReadOptions
} from '../diffs/git-blob-read'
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
  options: GitDiffReadOptions
): Promise<GitDiffResult> {
  const mode = toOid === null ? 'checkout' : 'textconv'
  const conversion = blobConversion(submoduleWorktreePath, innerPath, options, mode)
  const left = await readComparedBlobAtOidPath(
    submoduleWorktreePath,
    fromOid,
    innerPath,
    options,
    conversion
  )
  const right: GitBlobReadResult =
    toOid !== null
      ? await readComparedBlobAtOidPath(
          submoduleWorktreePath,
          toOid,
          innerPath,
          options,
          conversion
        )
      : await readSubmoduleWorkingSide(submoduleWorktreePath, innerPath, options)
  if (toOid === null && right.failed) {
    options.signal?.throwIfAborted()
    throw new Error(`Unable to read submodule file for diff: ${innerPath}`)
  }
  const result = buildDiffResult(
    left.content,
    right.content,
    left.isBinary,
    right.isBinary,
    innerPath,
    left.tooLarge === true || right.tooLarge === true
  )
  if (result.kind === 'binary' && !right.exists && !right.failed) {
    return { ...result, modifiedDeleted: true }
  }
  if (result.kind === 'text' && !result.largeDiffRenderLimit && right.utf8DiskSignature) {
    result.modifiedUtf8DiskSignature = await right.utf8DiskSignature()
  }
  return result
}

async function readSubmoduleWorkingSide(
  submoduleWorktreePath: string,
  innerPath: string,
  options: GitDiffReadOptions
): Promise<GitBlobReadResult> {
  const hostPath = resolveWorktreeHostPath(submoduleWorktreePath, options)
  if (!hostPath) {
    return { content: '', isBinary: false, exists: true, failed: true }
  }
  const working = await readWorkingTreeFile(join(hostPath, innerPath), options)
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
