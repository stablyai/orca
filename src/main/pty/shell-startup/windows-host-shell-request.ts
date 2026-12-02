import { win32 as pathWin32 } from 'node:path'
import type { WindowsPowerShellImplementation } from '../../providers/shell-launch/windows/powershell'
import { resolveWindowsPowerShellLaunchAsync } from '../../providers/shell-launch/windows/powershell-launch-async'
import type { WindowsPowerShellResolveOptions } from '../../providers/shell-launch/windows/pwsh-install-candidates'
import type { AsyncGitBashPathOptions } from './git-bash'
import { resolveWindowsGitBashShellOverrideAsync } from './git-bash-shell-override'

export type WindowsHostShellRequest = {
  shellOverride: string | undefined
  terminalWindowsPowerShellImplementation: WindowsPowerShellImplementation | undefined
}

/** The Rust terminal host spawns names as given, so Git Bash and PowerShell go by absolute path,
 *  and a PowerShell request carries the implementation that was found, never 'auto'. */
export async function resolveWindowsHostShellRequestAsync(
  request: WindowsHostShellRequest & { env: NodeJS.ProcessEnv | undefined },
  options: { gitBash?: AsyncGitBashPathOptions; powerShell?: WindowsPowerShellResolveOptions } = {}
): Promise<WindowsHostShellRequest> {
  const shellOverride = await resolveWindowsGitBashShellOverrideAsync(
    request.shellOverride,
    options.gitBash
  )
  const powerShell = await resolveWindowsPowerShellLaunchAsync(
    shellOverride,
    request.terminalWindowsPowerShellImplementation,
    { ...options.powerShell, env: request.env ?? options.powerShell?.env }
  )
  if (!powerShell) {
    return {
      shellOverride,
      terminalWindowsPowerShellImplementation: request.terminalWindowsPowerShellImplementation
    }
  }
  return {
    shellOverride: powerShell,
    terminalWindowsPowerShellImplementation:
      pathWin32.basename(powerShell).toLowerCase() === 'pwsh.exe' ? 'pwsh.exe' : 'powershell.exe'
  }
}
