import * as path from 'node:path'
import { joinWslUncGitPath } from '../../../../shared/file-access/wsl-paths'
import { resolveWorktreeHostPath } from '../../../../shared/git/metadata/git-metadata-path'
import { gitReportedPath } from '../git-pathspec'
import type { GitRuntimeOptions } from '../../command-runner/git-runtime-options'
import {
  readWorkingTreeFile,
  type GitBlobReadResult,
  type GitDiffReadOptions
} from './git-blob-read'

/** A worktree path with no host spelling is a read failure, never a proven deletion. */
const UNSPELLABLE_WORKING_TREE_READ: GitBlobReadResult = {
  content: '',
  isBinary: false,
  exists: true,
  failed: true
}

/** Where the host opens a worktree file; null where the worktree has no host spelling. WSL Git names a Linux path. */
export function workingTreeDiskPath(
  worktreePath: string,
  filePath: string,
  options: GitRuntimeOptions
): string | null {
  const hostWorktreePath = resolveWorktreeHostPath(worktreePath, options)
  return hostWorktreePath
    ? (joinWslUncGitPath(hostWorktreePath, gitReportedPath(filePath, worktreePath, options)) ??
        path.join(hostWorktreePath, filePath))
    : null
}

/** The working tree's side of a diff. */
export async function readWorkingTreeSide(
  worktreePath: string,
  filePath: string,
  options: GitDiffReadOptions,
  readLinkText = false
): Promise<GitBlobReadResult> {
  const diskPath = workingTreeDiskPath(worktreePath, filePath, options)
  return diskPath
    ? readWorkingTreeFile(diskPath, options, readLinkText)
    : UNSPELLABLE_WORKING_TREE_READ
}
