import { basename, dirname, join } from 'node:path'
import { resolveWorktreeHostPath } from '#shared/git/metadata/git-metadata-path'
import { wslDistroForCommand } from '#shared/file-access/wsl-paths'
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
    // A bare repo kept among tracked files is the outer repo's content, never a repo to read from.
    const revParse = ['-c', 'safe.bareRepository=explicit', 'rev-parse']
    const gitOptions = gitReadOptionsForWorktree(fileDir, options)
    const { stdout } = await gitExecFileAsync(
      [...revParse, '--show-prefix', '--show-toplevel'],
      gitOptions
    )
    // Either path can contain newlines. Only then ask Git for the prefix on its own.
    let prefixRecord = stdout.slice(0, stdout.indexOf('\n') + 1)
    if (stdout.slice(prefixRecord.length, -1).includes('\n')) {
      prefixRecord = (await gitExecFileAsync([...revParse, '--show-prefix'], gitOptions)).stdout
      if (!stdout.startsWith(prefixRecord)) {
        return { repoPath: worktreePath, filePath }
      }
    }
    // Only the root can end in a real CR. The prefix is empty or ends in a slash.
    const endingLength = prefixRecord.endsWith('\r\n') ? 2 : 1
    const prefix = prefixRecord.slice(0, -endingLength)
    const repoPath = resolveWorktreeHostPath(stdout.slice(prefixRecord.length, -endingLength), {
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
