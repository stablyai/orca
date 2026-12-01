import type { AgentStartupShell } from '../../../../shared/agent-launch/startup/tui-agent-startup-shell'
import type { ProjectExecutionRuntimeResolution } from '../../../../shared/execution-host/project-execution-runtime'
import {
  resolveLocalWindowsTerminalRuntimeOptions,
  type LocalWindowsTerminalRuntimeOptions
} from '../../../../shared/shell/launch/local-windows-terminal-runtime'
import {
  canonicalizeWindowsShellOverride,
  resolveWindowsShellStartupFamily
} from '../../../../shared/shell/launch/windows-terminal-shell'

type LaunchShellInputs = {
  connectionId?: string | null
  plannedPty?: LocalWindowsTerminalRuntimeOptions
  shellOverride?: string
  projectRuntime?: ProjectExecutionRuntimeResolution
  getSettings?: () => Parameters<typeof resolveLocalWindowsTerminalRuntimeOptions>[0]['settings']
}

/** The shell family that will parse a launch command, or `unknown` when the host's shell is not visible here. */
export function resolveLaunchHookShell(inputs: LaunchShellInputs): AgentStartupShell | 'unknown' {
  if (inputs.connectionId) {
    return 'unknown'
  }
  if (process.platform !== 'win32') {
    return 'posix'
  }
  // Why no sshLoginShell: it only swaps one PowerShell binary for another, so the family is the same.
  const { shellOverride } =
    inputs.plannedPty ??
    resolveLocalWindowsTerminalRuntimeOptions({
      requestedShellOverride: inputs.shellOverride,
      settings: inputs.getSettings?.(),
      projectRuntime: inputs.projectRuntime,
      fallbackHostShell: process.env.COMSPEC || 'powershell.exe'
    })
  return resolveWindowsShellStartupFamily(
    shellOverride ? (canonicalizeWindowsShellOverride(shellOverride) ?? shellOverride) : undefined
  )
}
