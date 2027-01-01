import { lstat } from 'node:fs/promises'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { resolveWorktreeHostPath } from '#shared/git/metadata/git-metadata-path'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import {
  gitReadOptionsForWorktree,
  type GitRuntimeOptions
} from '../../command-runner/git-runtime-options'
import { resolveSubmoduleWorktreePath } from '../../source-control/submodules/submodule-paths'

export async function firstDisplacedSubmoduleWithIgnoredFiles(
  worktreePath: string,
  targetRevision: string,
  options: GitRuntimeOptions
): Promise<string | null> {
  const execution = gitReadOptionsForWorktree(worktreePath, {
    ...options,
    admissionTier: 'interactive'
  })
  // A gitlink disappearing from the index can take its ignored files with it.
  // Reverse the index diff so the current gitlink is the old mode, even under a removed directory.
  const { stdout } = await gitExecFileAsync(
    [
      'diff-index',
      '--cached',
      '-R',
      '--raw',
      '-z',
      '--no-renames',
      '--ignore-submodules=none',
      '--diff-filter=DT',
      targetRevision,
      '--'
    ],
    execution
  )
  const records = stdout.split('\0')
  for (let index = 0; index + 1 < records.length; index += 2) {
    const path = records[index + 1]
    if (!records[index].startsWith(':160000 ') || !path) {
      continue
    }
    const checkout = resolveSubmoduleWorktreePath(worktreePath, path)
    const directory = await lstat(resolveWorktreeHostPath(checkout, options) ?? checkout).catch(
      (error: unknown) => {
        if (isDefinitiveAbsence(error)) {
          return null
        }
        throw error
      }
    )
    if (!directory?.isDirectory()) {
      continue
    }
    const ignored = await gitExecFileAsync(
      ['-C', path, 'ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'],
      execution
    )
    if (ignored.stdout) {
      return path
    }
  }
  return null
}
