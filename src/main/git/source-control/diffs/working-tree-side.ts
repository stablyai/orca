import { lstat } from 'node:fs/promises'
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

/**
 * Whether a directory between the worktree root and the file's parent is a symlink, which Git's tree
 * still records as a directory; the file then lives in another tree, so the read treats it as absent.
 */
export async function pathBelowSymlink(diskPath: string, worktreePath: string): Promise<boolean> {
  const root = path.resolve(worktreePath)
  const directories: string[] = []
  // Walk up only as far as the worktree root; a symlink above it is the user's own spelling.
  for (
    let current = path.dirname(diskPath);
    isBelow(root, current);
    current = path.dirname(current)
  ) {
    directories.push(current)
  }
  // Why: asked at once, since on a network share every directory costs the same wait. An unreadable one
  // is reported by the file read itself.
  const stats = await Promise.all(
    directories.map((directory) => lstat(directory).catch(() => null))
  )
  return stats.some((info) => info?.isSymbolicLink() === true)
}

function isBelow(root: string, directory: string): boolean {
  const relative = path.relative(root, directory)
  return (
    relative !== '' &&
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  )
}

/** The working tree's side of a diff. */
export async function readWorkingTreeSide(
  worktreePath: string,
  filePath: string,
  options: GitDiffReadOptions,
  readLinkText = false
): Promise<GitBlobReadResult> {
  const diskPath = workingTreeDiskPath(worktreePath, filePath, options)
  if (!diskPath) {
    return UNSPELLABLE_WORKING_TREE_READ
  }
  const hostWorktreePath = resolveWorktreeHostPath(worktreePath, options)
  // Why: the checkpoint holds the file under a directory the checkout has since replaced with a link.
  if (hostWorktreePath && (await pathBelowSymlink(diskPath, hostWorktreePath))) {
    return { content: '', isBinary: false, exists: false }
  }
  return readWorkingTreeFile(diskPath, options, readLinkText)
}
