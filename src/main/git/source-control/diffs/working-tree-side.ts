import * as path from 'node:path'
import { joinWslUncGitPath } from '../../../../shared/file-access/wsl-paths'
import { resolveWorktreeHostPath } from '../../../../shared/git/metadata/git-metadata-path'
import { gitReportedPath } from '../git-pathspec'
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

/** The working tree's side of a diff. WSL Git can use a Linux cwd while Node needs its Win32 spelling. */
export async function readWorkingTreeSide(
  worktreePath: string,
  filePath: string,
  options: GitDiffReadOptions,
  /** Reads a symlink as Git stores it, for read-only comparisons; the editable side follows the link. */
  readLinkText = false
): Promise<GitBlobReadResult> {
  const hostWorktreePath = resolveWorktreeHostPath(worktreePath, options)
  return hostWorktreePath
    ? readWorkingTreeFile(
        joinWslUncGitPath(hostWorktreePath, gitReportedPath(filePath, worktreePath, options)) ??
          path.join(hostWorktreePath, filePath),
        options,
        readLinkText
      )
    : UNSPELLABLE_WORKING_TREE_READ
}
