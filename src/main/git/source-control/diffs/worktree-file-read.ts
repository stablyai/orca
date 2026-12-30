import { join } from 'node:path'
import { validateWorktreeLeafPath } from '#shared/git/paths/git-discard-path-safety'
import { joinWslUncGitPath } from '../../../../shared/file-access/wsl-paths'
import { resolveWorktreeHostPath } from '../../../../shared/git/metadata/git-metadata-path'
import { gitReportedPath } from '../git-pathspec'
import {
  type GitBlobReadResult,
  type GitDiffReadOptions,
  readWorkingTreeFile
} from './git-blob-read'

/** WSL Git can use a Linux cwd while Node needs its Win32 spelling. */
export async function readWorktreeFile(
  worktreePath: string,
  filePath: string,
  options: GitDiffReadOptions & { validateWorktreePath?: boolean }
): Promise<GitBlobReadResult> {
  const hostWorktreePath = resolveWorktreeHostPath(worktreePath, options)
  if (!hostWorktreePath) {
    // No host spelling is a read failure, never a proven deletion.
    return { content: '', isBinary: false, exists: true, failed: true }
  }
  const target =
    joinWslUncGitPath(hostWorktreePath, gitReportedPath(filePath, worktreePath, options)) ??
    join(hostWorktreePath, filePath)
  return readWorkingTreeFile(
    options.validateWorktreePath
      ? await validateWorktreeLeafPath(hostWorktreePath, target)
      : target,
    options
  )
}
