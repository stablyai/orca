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

function parseGitBooleanConfigValue(raw: string | undefined): boolean | null {
  if (raw === undefined) {
    return false
  }
  switch (raw.trim().toLowerCase()) {
    case 'true':
    case 'yes':
    case 'on':
    case '1':
      return true
    case 'false':
    case 'no':
    case 'off':
    case '0':
    case '':
      return false
    default:
      return null
  }
}

async function readSubmoduleRecurse(
  worktreePath: string,
  options: GitRuntimeOptions
): Promise<boolean> {
  const stamped = await readStampedGitConfig(worktreePath, options)
  if (stamped) {
    const parsed = parseGitBooleanConfigValue(stamped.values.get('submodule.recurse'))
    if (parsed !== null) {
      return parsed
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
