import { join } from 'node:path'
import type { GitDiffResult } from '../../../../shared/git/diff/git-diff-compare-types'
import { resolveWorktreeHostPath } from '../../../../shared/git/metadata/git-metadata-path'
import type { GitRuntimeOptions } from '../../command-runner/git-runtime-options'
import { buildDiffResult } from '../diffs/diff-result'
import {
  blobConversion,
  type GitBlobReadResult,
  readGitBlobAtOidPath,
  readWorkingTreeFile,
  type GitDiffReadOptions
} from '../diffs/git-blob-read'
import { resolveSubmoduleWorktreePath } from './submodule-paths'
import {
  readGitlinkOidFromIndex,
  readGitlinkOidFromTree,
  readWorkingSubmoduleHead,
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
  let originalContent = ''
  let modifiedContent = ''
  let originalIsBinary = false
  let modifiedIsBinary = false
  let tooLarge = false
  let modifiedDeleted = false
  let workingReadFailed = false
  let modifiedUtf8DiskSignature: GitBlobReadResult['utf8DiskSignature']
  try {
    const left = await readGitBlobAtOidPath(
      submoduleWorktreePath,
      fromOid,
      innerPath,
      options,
      conversion
    )
    originalContent = left.content
    originalIsBinary = left.isBinary
    const hostPath = resolveWorktreeHostPath(submoduleWorktreePath, options)
    const right: GitBlobReadResult =
      toOid !== null
        ? await readGitBlobAtOidPath(submoduleWorktreePath, toOid, innerPath, options, conversion)
        : hostPath
          ? await readWorkingTreeFile(join(hostPath, innerPath), options)
          : { content: '', isBinary: false, exists: true, failed: true }
    // Git tree entries can be valid empty sides of file/directory changes.
    workingReadFailed = toOid === null && right.failed === true
    modifiedContent = right.content
    modifiedIsBinary = right.isBinary
    tooLarge = left.tooLarge === true || right.tooLarge === true
    modifiedDeleted = !right.exists && !right.failed
    modifiedUtf8DiskSignature = right.utf8DiskSignature
  } catch {}
  if (workingReadFailed) {
    options.signal?.throwIfAborted()
    throw new Error(`Unable to read submodule file for diff: ${innerPath}`)
  }
  const result = buildDiffResult(
    originalContent,
    modifiedContent,
    originalIsBinary,
    modifiedIsBinary,
    innerPath,
    tooLarge
  )
  if (result.kind === 'binary' && modifiedDeleted) {
    return { ...result, modifiedDeleted: true }
  }
  if (result.kind === 'text' && !result.largeDiffRenderLimit && modifiedUtf8DiskSignature) {
    result.modifiedUtf8DiskSignature = await modifiedUtf8DiskSignature()
  }
  return result
}
