import type { GitStatusEntry } from '../../../../shared/git/status/git-status-types'
import { isWorktreeUndiscardableGitlink } from '../../../../shared/source-control/listing/source-control-discard-all-sequence'

import {
  type GitRuntimeOptions,
  gitReadOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { readStampedGitConfig } from '../input-stamps/stamped-git-config'

/** Plain `git restore` recurses into submodules when submodule.recurse is on, so those gitlinks stay discardable. */
export async function markRecursiveSubmoduleRestores(
  worktreePath: string,
  entries: GitStatusEntry[],
  options: GitRuntimeOptions = {}
): Promise<GitStatusEntry[]> {
  if (!entries.some(isWorktreeUndiscardableGitlink)) {
    return entries
  }
  if (!(await readSubmoduleRecurse(worktreePath, options))) {
    return entries
  }
  return entries.map((entry) =>
    entry.submodule ? { ...entry, submodule: { ...entry.submodule, restoreRecurses: true } } : entry
  )
}

function isGitConfigTruthy(value: string | undefined): boolean {
  const normalized = value?.trim().toLowerCase()
  return normalized === 'true' || normalized === 'yes' || normalized === 'on' || normalized === '1'
}

async function readSubmoduleRecurse(
  worktreePath: string,
  options: GitRuntimeOptions
): Promise<boolean> {
  const stampedConfig = await readStampedGitConfig(worktreePath, options)
  if (stampedConfig !== null) {
    return isGitConfigTruthy(stampedConfig.values.get('submodule.recurse'))
  }
  try {
    const { stdout } = await gitExecFileAsync(
      ['config', '--bool', '--get', 'submodule.recurse'],
      gitReadOptionsForWorktree(worktreePath, options)
    )
    return stdout.trim() === 'true'
  } catch {
    // Unset (exit 1) or invalid config: restore will not recurse, so keep discard hidden.
    return false
  }
}
