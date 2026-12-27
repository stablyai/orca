import { errnoCodeOrUnknown } from '#shared/errors/errno-code'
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
  hasUnbornHead,
  readComparedBlobAtOidPath,
  readDiffEntry,
  readGitBlobAtIndexPath,
  readGitBlobAtOidPath,
  UnreadableGitBlobError,
  type GitDiffReadOptions
} from '../diffs/git-blob-read'
import { workingTreeReadFailure } from '../diffs/working-tree-read-failure'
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
  const readIndex = () => readDiffEntry(worktreePath, undefined, submodulePath, options, 'preview')
  const index = staged || !compareAgainstHead ? await readIndex() : undefined
  const headPath = staged ? (options.oldPath ?? submodulePath) : submodulePath
  const fromHead = staged || compareAgainstHead || index?.type === 'unmerged'
  const head = fromHead
    ? await readDiffEntry(worktreePath, 'HEAD', headPath, options, 'preview')
    : undefined
  const readSide = async (ref: 'HEAD' | 'index'): Promise<GitBlobReadResult> => {
    const entry = ref === 'HEAD' ? head : index
    if (entry?.type === 'commit') {
      return { content: subprojectCommitText(entry.oid), isBinary: false, exists: true }
    }
    if (entry?.type !== 'blob') {
      return { content: '', isBinary: false, exists: false }
    }
    const path = ref === 'HEAD' ? headPath : submodulePath
    const conversion = blobConversion(worktreePath, path, options, staged ? 'textconv' : 'checkout')
    const blob = await (ref === 'HEAD'
      ? readGitBlobAtOidPath(worktreePath, ref, path, options, conversion)
      : readGitBlobAtIndexPath(worktreePath, path, options, conversion))
    if (blob.failed) {
      throw new UnreadableGitBlobError(path, entry.oid)
    }
    return blob
  }

  // A HEAD comparison only needs the index if the checkout is unpopulated.
  const readFallbackPointer = async (): Promise<string> => {
    const entry = compareAgainstHead ? await readIndex() : index
    const pointer = entry?.type === 'unmerged' ? head : entry
    return pointer?.type === 'commit' ? pointer.oid : ''
  }
  const left = await readSide(fromHead ? 'HEAD' : 'index')
  const right = staged
    ? await readSide('index')
    : await readSubmoduleWorkingSide(worktreePath, submodulePath, options, {
        compareAgainstHead,
        readFallbackPointer
      })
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
  root?: { compareAgainstHead: boolean; readFallbackPointer: () => Promise<string> }
): Promise<GitBlobReadResult> {
  const working = await readWorktreeFile(submoduleWorktreePath, innerPath, {
    ...options,
    validateWorktreePath: !!root
  }).catch((error: unknown) => {
    // The editor supplies the modified text. Invalid paths must still fail.
    if (!root?.compareAgainstHead || errnoCodeOrUnknown(error) === 'unknown') {
      throw error
    }
    return workingTreeReadFailure(error)
  })
  if (!working.isDirectory) {
    return working
  }
  const indexOid = root
    ? ''
    : await readGitlinkOidFromIndexStrict(submoduleWorktreePath, innerPath, options)
  if (!root && !indexOid) {
    return working
  }
  const nestedPath = resolveSubmoduleWorktreePath(submoduleWorktreePath, innerPath)
  let workingOid: string
  try {
    workingOid = await readWorkingSubmoduleHeadAtRoot(nestedPath, options)
  } catch (error) {
    // A checkout without a commit yet has no pointer to show.
    if (root && (await hasUnbornHead(nestedPath, options))) {
      return working
    }
    throw error
  }
  const oid = workingOid || (root ? await root.readFallbackPointer() : indexOid)
  if (!oid) {
    return working
  }
  return {
    content: subprojectCommitText(oid),
    isBinary: false,
    exists: true
  }
}
