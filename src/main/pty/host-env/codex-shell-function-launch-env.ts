import type { CodexAccountSelectionTarget } from '#shared/agent-accounts/codex/codex-selection-lane'
import { routeCodexLaunchThroughShellFunction } from '#shared/agent-launch/startup/codex-shell-function-launch'
import { SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV } from '#shared/agent-launch/startup/setup-agent-sequencing'
import type { AgentStartupShell } from '#shared/agent-launch/startup/tui-agent-startup-shell'
import { CODEX_SHELL_FUNCTION_BINARY_ENV } from '#shared/shell/launch/agents/codex-shell-function'
import { shellWrapsCodexLaunch } from './remote-viewer-clipboard-env'

type CodexShellFunctionLaunchInput = {
  connectionId: string | undefined
  codexRuntime: CodexAccountSelectionTarget['runtime']
  expectedWslDistro: string | null
  effectiveWindowsShell: string | undefined
  effectiveShellOverride: string | undefined
  defaultShell: string | undefined
  shell: AgentStartupShell
  launchCommand: string | undefined
  env: Record<string, string>
  envToDelete: string[]
}

/** Route full-path local/WSL Codex launches through Orca's `__orca_codex_launch` helper.
 *  Sequenced launches scope `ORCA_CODEX_BINARY` inline so the parent shell never keeps a stale copy. */
export function applyCodexShellFunctionLaunch(
  options: CodexShellFunctionLaunchInput
): string | undefined {
  const hostShellPath =
    options.codexRuntime === 'wsl' || options.expectedWslDistro
      ? 'wsl'
      : process.platform === 'win32'
        ? options.effectiveWindowsShell
        : (options.effectiveShellOverride ?? options.defaultShell ?? process.env.SHELL)
  if (options.connectionId || !shellWrapsCodexLaunch(hostShellPath)) {
    return options.launchCommand
  }
  const routedDirect =
    options.launchCommand !== undefined
      ? routeCodexLaunchThroughShellFunction(options.launchCommand, options.shell)
      : null
  if (routedDirect) {
    options.env[CODEX_SHELL_FUNCTION_BINARY_ENV] = routedDirect.binary
    const deleteIndex = options.envToDelete.indexOf(CODEX_SHELL_FUNCTION_BINARY_ENV)
    if (deleteIndex !== -1) {
      options.envToDelete.splice(deleteIndex, 1)
    }
    return routedDirect.command
  }
  const sequenced = options.env[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]
  const routedSequenced = sequenced
    ? routeCodexLaunchThroughShellFunction(sequenced, options.shell, { inlineBinaryEnv: true })
    : null
  if (routedSequenced) {
    options.env[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV] = routedSequenced.command
  }
  return options.launchCommand
}
