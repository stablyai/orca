import type { AgentStartupShell } from '../../../../shared/agent-launch/startup/tui-agent-startup-shell'
import type { ProjectExecutionRuntimeResolution } from '../../../../shared/execution-host/project-execution-runtime'
import type { LocalWindowsTerminalRuntimeOptions } from '../../../../shared/shell/launch/local-windows-terminal-runtime'
import {
  canonicalizeWindowsShellOverride,
  resolveWindowsShellStartupFamily
} from '../../../../shared/shell/launch/windows-terminal-shell'
import { resolveLocalPtyOptions } from '../../../workspaces/execution-host/local-project-runtime-pty-options'

type LaunchShellInputs = {
  connectionId?: string | null
  plannedPty?: LocalWindowsTerminalRuntimeOptions
  shellOverride?: string
  projectRuntime?: ProjectExecutionRuntimeResolution
  getSettings?: () => Parameters<typeof resolveLocalPtyOptions>[0]
}

/** The shell family that will parse a launch command; the same one startup commands are quoted for. */
export function resolveLaunchHookShell(inputs: LaunchShellInputs): AgentStartupShell {
  // Why posix for SSH: the remote host's shell is not visible here, and startup quoting assumes POSIX there.
  if (inputs.connectionId || process.platform !== 'win32') {
    return 'posix'
  }
  const { shellOverride } =
    inputs.plannedPty ??
    resolveLocalPtyOptions(
      inputs.getSettings?.(),
      inputs.projectRuntime,
      inputs.shellOverride,
      process.env.COMSPEC || 'powershell.exe'
    )
  return resolveWindowsShellStartupFamily(
    shellOverride ? (canonicalizeWindowsShellOverride(shellOverride) ?? shellOverride) : undefined
  )
}
