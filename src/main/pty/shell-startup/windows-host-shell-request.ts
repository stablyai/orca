import {
  isWindowsCustomShellLaunch,
  type WindowsCustomShellOptions
} from '#shared/shell/launch/terminal-default-shell'
import type { WindowsPowerShellImplementation } from '../../providers/shell-launch/windows/powershell'
import { resolveWindowsPowerShellLaunchAsync } from '../../providers/shell-launch/windows/powershell-launch-async'
import type { WindowsPowerShellResolveOptions } from '../../providers/shell-launch/windows/pwsh-install-candidates'
import type { AsyncGitBashPathOptions } from './git-bash'
import { resolveWindowsGitBashShellOverrideAsync } from './git-bash-shell-override'

export type WindowsHostShellRequest = {
  shellOverride: string | undefined
  terminalWindowsPowerShellImplementation: WindowsPowerShellImplementation | undefined
}

/** The Rust terminal host spawns names as given, so Git Bash and PowerShell go by absolute path;
 *  a resolved PowerShell request carries no implementation, so no host re-resolves it. */
export async function resolveWindowsHostShellRequestAsync(
  request: WindowsCustomShellOptions & {
    terminalWindowsPowerShellImplementation?: WindowsPowerShellImplementation
    env?: NodeJS.ProcessEnv
  },
  options: { gitBash?: AsyncGitBashPathOptions; powerShell?: WindowsPowerShellResolveOptions } = {}
): Promise<WindowsHostShellRequest> {
  if (
    (options.powerShell?.platform ?? process.platform) === 'win32' &&
    isWindowsCustomShellLaunch(request)
  ) {
    return {
      shellOverride: request.shellOverride,
      terminalWindowsPowerShellImplementation: undefined
    }
  }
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
  // An absolute exe is spawned as given; Rust hosts from before this change rewrote any path to a
  // bare pwsh.exe when an implementation came with it, which leaves a dead tab for pwsh off PATH.
  return { shellOverride: powerShell, terminalWindowsPowerShellImplementation: undefined }
}
