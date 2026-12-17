import type { GitDiffResult } from '../../../../shared/git/diff/git-diff-compare-types'
import type { GitRuntimeOptions } from '../../command-runner/git-runtime-options'
import { buildBlobDiffResult, buildDiffResult } from '../diffs/diff-result'
import {
  type BlobConversion,
  blobConversion,
  type GitBlobReadResult,
  readGitBlobAtOidPath,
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

/** Show committed inner-file changes when a clean submodule's gitlink moved. */
export async function buildSubmoduleInnerCommitRangeDiff(
  submoduleWorktreePath: string,
  innerPath: string,
  fromOid: string,
  toOid: string,
  options: GitDiffReadOptions,
  mode: BlobConversion['mode']
): Promise<GitDiffResult> {
  const conversion = blobConversion(submoduleWorktreePath, innerPath, options, mode)
  let left: GitBlobReadResult | undefined
  let right: GitBlobReadResult | undefined
  try {
    left = await readGitBlobAtOidPath(
      submoduleWorktreePath,
      fromOid,
      innerPath,
      options,
      conversion
    )
    right = await readGitBlobAtOidPath(submoduleWorktreePath, toOid, innerPath, options, conversion)
  } catch {}
  const result = buildBlobDiffResult(left, right, innerPath, options.maxContentBytes)
  if (result.kind === 'text' && !result.largeDiffRenderLimit && right?.utf8DiskSignature) {
    result.modifiedUtf8DiskSignature = await right.utf8DiskSignature()
    result.modifiedFromCommit = true
    if (right.rawDiskSignature) {
      result.modifiedRawDiskSignature = await right.rawDiskSignature()
    }
  }
  return result
}
