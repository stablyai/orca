import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { ProjectExecutionRuntimeResolution } from '../../../shared/execution-host/project-execution-runtime'
import {
  resolveLocalWindowsTerminalRuntimeOptions,
  type LocalWindowsTerminalRuntimeOptions
} from '../../../shared/shell/launch/local-windows-terminal-runtime'
import { resolveCachedWindowsTerminalShell } from '../../pty/shell-startup/git-bash'
import { resolveManagedSshHostLoginShell } from '../../pty/shell-startup/managed-ssh-host-login-shell'

export type LocalPtySettings = Partial<
  Pick<GlobalSettings, 'terminalWindowsShell' | 'terminalWindowsWslDistro' | 'terminalDefaultShell'>
>

/** Throws for a Windows runtime that needs repair. */
export function resolveLocalPtyOptions(
  settings: LocalPtySettings | undefined,
  projectRuntime: ProjectExecutionRuntimeResolution | undefined,
  requestedShellOverride: string | undefined,
  /** Replaces a `wsl.exe` setting on a Windows-host runtime; absent is `powershell.exe`. */
  fallbackHostShell?: string,
  options: { deferGitBashFallback?: boolean } = {}
): LocalWindowsTerminalRuntimeOptions {
  if (process.platform !== 'win32') {
    return {
      shellOverride: requestedShellOverride ?? (settings?.terminalDefaultShell || undefined),
      terminalWindowsWslDistro: null
    }
  }
  const resolved = resolveLocalWindowsTerminalRuntimeOptions({
    requestedShellOverride,
    settings,
    projectRuntime,
    fallbackHostShell,
    sshLoginShell: resolveManagedSshHostLoginShell()
  })
  if (options.deferGitBashFallback) {
    return resolved
  }
  const shellOverride = resolveCachedWindowsTerminalShell(resolved.shellOverride)
  return shellOverride === resolved.shellOverride ? resolved : { ...resolved, shellOverride }
}
