import { basename, dirname, join } from 'node:path'
import { resolveWorktreeHostPath } from '../../../shared/git/metadata/git-metadata-path'
import { wslDistroForCommand } from '../../../shared/file-access/wsl-paths'
import { gitExecFileAsync } from '../command-runner/git-exec-file'
import {
  gitReadOptionsForWorktree,
  type GitRuntimeOptions
} from '../command-runner/git-runtime-options'

/**
 * The repo Git finds from a file's own folder and the file's path in it. A submodule, nested
 * clone, nested worktree or linked folder can make that differ from the open worktree.
 */
export async function resolveFileRepository(
  worktreePath: string,
  filePath: string,
  options: GitRuntimeOptions
): Promise<{ repoPath: string; filePath: string }> {
  const fileDir = join(worktreePath, dirname(filePath))
  try {
    const { stdout } = await gitExecFileAsync(
      // A bare repo kept among tracked files is the outer repo's content, never a repo to read from.
      ['-c', 'safe.bareRepository=explicit', 'rev-parse', '--show-prefix', '--show-toplevel'],
      gitReadOptionsForWorktree(fileDir, options)
    )
    // The prefix line is empty at the repo root, and a folder name can itself hold a newline.
    const [prefix, ...rootLines] = stdout.replace(/\r/g, '').replace(/\n$/, '').split('\n')
    const repoPath = resolveWorktreeHostPath(rootLines.join('\n'), {
      ...options,
      wslDistro: wslDistroForCommand(fileDir, options.wslDistro) ?? undefined
    })
    if (repoPath) {
      const gitPath = `${prefix}${basename(filePath)}`
      // macOS Git composes the prefix even when the index holds the folder decomposed.
      const sameName = gitPath.normalize('NFC') === filePath.normalize('NFC')
      return { repoPath, filePath: sameName ? filePath : gitPath }
    }
  } catch {
    // The folder is gone, or Git cannot read a repo there.
  }
  return { repoPath: worktreePath, filePath }
}
