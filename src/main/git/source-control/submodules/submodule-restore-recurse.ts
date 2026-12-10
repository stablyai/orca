import type { GitStatusEntry } from '../../../../shared/git/status/git-status-types'
import { isWorktreeUndiscardableGitlink } from '../../../../shared/source-control/listing/source-control-discard-all-sequence'

import {
  type GitRuntimeOptions,
  gitReadOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import {
  isGitConfigTrue,
  type StampedGitConfigKey
} from '../input-stamps/stamped-git-config-parser'

/** Plain `git restore` recurses into submodules when submodule.recurse is on, so those gitlinks stay discardable. */
export async function markRecursiveSubmoduleRestores(
  worktreePath: string,
  entries: GitStatusEntry[],
  options: GitRuntimeOptions = {},
  readConfigValues?: () => Promise<ReadonlyMap<StampedGitConfigKey, string> | null>
): Promise<GitStatusEntry[]> {
  if (!entries.some(isWorktreeUndiscardableGitlink)) {
    return entries
  }
  if (!(await readSubmoduleRecurse(worktreePath, options, readConfigValues))) {
    return entries
  }
  return entries.map((entry) =>
    entry.submodule ? { ...entry, submodule: { ...entry.submodule, restoreRecurses: true } } : entry
  )
}

async function readSubmoduleRecurse(
  worktreePath: string,
  options: GitRuntimeOptions,
  readConfigValues?: () => Promise<ReadonlyMap<StampedGitConfigKey, string> | null>
): Promise<boolean> {
  // Reuse the status read's config snapshot; null means its files cannot be stamped (WSL).
  if (readConfigValues) {
    const values = await readConfigValues().catch(() => null)
    if (values) {
      return isGitConfigTrue(values.get('submodule.recurse'))
    }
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
