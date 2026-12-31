import { parseWslPath } from '../../../wsl/filesystem/unc-path-access'
import { translateWslOutputPath } from '../../command-runner/host-routing/wsl-path-translation'
import type { GitWorktreeExecOptions } from '../worktree-operation-options'

export function buildWorktreeAdminOptions(repoPath: string, options: GitWorktreeExecOptions) {
  const wslRepo = parseWslPath(repoPath)
  const wslDistro = wslRepo?.distro ?? options.wslDistro
  return {
    wslRepo,
    adminOptions: {
      ...(options.wslDistro ? { wslDistro: options.wslDistro } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
      ...(wslDistro
        ? {
            translateGuestPath: (linuxPath: string) =>
              translateWslOutputPath(linuxPath, repoPath, options)
          }
        : {})
    }
  }
}
