import type { gitOptionsForWorktree } from '../../command-runner/git-runtime-options'
import { gitStreamStdout } from '../../command-runner/git-stream-stdout'

// `git ls-files -u` records contain `<mode> <oid> <stage>\t`; unanchored matching ignores WSL login-shell noise even without a trailing newline.
const UNMERGED_STAGE_RECORD = /[0-7]{6} [0-9a-f]{40,64} [1-3]\t/

/** Whether the index still holds conflicts; stops Git at the first one. */
export async function hasUnmergedEntries(
  execution: ReturnType<typeof gitOptionsForWorktree>
): Promise<boolean> {
  let found = false
  let tail = ''
  await gitStreamStdout(['ls-files', '-u', '--', ':/'], {
    cwd: execution.cwd,
    ...(execution.wslDistro ? { wslDistro: execution.wslDistro } : {}),
    ...(execution.signal ? { signal: execution.signal } : {}),
    ...(execution.admissionTier ? { admissionTier: execution.admissionTier } : {}),
    onStdout: (chunk) => {
      const window = tail + chunk
      if (UNMERGED_STAGE_RECORD.test(window)) {
        found = true
        return true
      }
      tail = window.length > 80 ? window.slice(-80) : window
      return undefined
    }
  })
  return found
}
