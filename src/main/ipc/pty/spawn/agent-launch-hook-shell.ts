import type { AgentStartupShell } from '../../../../shared/agent-launch/startup/tui-agent-startup-shell'
import type { ProjectExecutionRuntimeResolution } from '../../../../shared/execution-host/project-execution-runtime'
import {
  resolveLocalWindowsTerminalRuntimeOptions,
  type LocalWindowsTerminalRuntimeOptions
} from '../../../../shared/shell/launch/local-windows-terminal-runtime'
import { ORCAD_MANAGED_ACTIVATION_ROOT_ENV } from '../../../../shared/remote-runtime/serve-supervisor/orcad-managed-launch-env'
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
  // Why unknown: a managed SSH host may swap in its OpenSSH login shell, which resolving would need a blocking file read to learn.
  if (!inputs.plannedPty && process.env[ORCAD_MANAGED_ACTIVATION_ROOT_ENV]) {
    return 'unknown'
  }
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
