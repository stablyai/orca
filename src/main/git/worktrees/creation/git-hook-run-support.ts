import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { withLocalGitCapabilityCacheForExecution } from '../../command-runner/host-routing/git-capability-state'
import { gitExecOptions, type GitWorktreeExecOptions } from '../worktree-operation-options'

const GIT_HOOK_RUN_MIN_MAJOR = 2
const GIT_HOOK_RUN_MIN_MINOR = 36

export function supportsGitHookRunVersion(versionOutput: string): boolean {
  const match = /\bgit version (\d+)\.(\d+)/i.exec(versionOutput)
  if (!match) {
    return false
  }
  const major = Number(match[1])
  const minor = Number(match[2])
  return (
    major > GIT_HOOK_RUN_MIN_MAJOR ||
    (major === GIT_HOOK_RUN_MIN_MAJOR && minor >= GIT_HOOK_RUN_MIN_MINOR)
  )
}

/** Detect `git hook run --ignore-missing` (Git >= 2.36) via `git --version` instead of sniffing hook output. */
export async function supportsGitHookRun(
  cwd: string,
  options: GitWorktreeExecOptions = {}
): Promise<boolean> {
  return withLocalGitCapabilityCacheForExecution(
    { cwd, wslDistro: options.wslDistro, signal: options.signal },
    async (capabilities) => {
      if (capabilities.isKnownSupported('git-hook-run')) {
        return true
      }
      if (!capabilities.shouldTry('git-hook-run')) {
        return false
      }
      try {
        const { stdout } = await gitExecFileAsync(['--version'], gitExecOptions(cwd, options))
        if (supportsGitHookRunVersion(stdout)) {
          capabilities.rememberSupported('git-hook-run')
          return true
        }
        capabilities.rememberUnsupported('git-hook-run')
        return false
      } catch {
        return false
      }
    }
  )
}
