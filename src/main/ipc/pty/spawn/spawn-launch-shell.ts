import type { CodexAccountSelectionTarget } from '#shared/agent-accounts/codex/codex-selection-lane'
import {
  resolveStartupShell,
  type AgentStartupShell
} from '#shared/agent-launch/startup/tui-agent-startup-shell'
import {
  resolveAvailableWindowsTerminalShell,
  resolveLocalWindowsAgentStartupShell
} from '#shared/shell/launch/windows-terminal-shell'
import { resolveEffectiveWindowsTerminalShellAsync } from '../../../pty/shell-startup/git-bash'

export async function resolvePtySpawnLaunchShell(input: {
  connectionId: string | undefined
  codexRuntime: CodexAccountSelectionTarget['runtime']
  expectedWslDistro: string | null
  shellOverride: string | undefined
  gitBashAvailable?: boolean
  terminalWindowsShell: string | null | undefined
}): Promise<{
  shell: AgentStartupShell
  effectiveShellOverride: string | undefined
  shouldResolveLocalGitBash: boolean
}> {
  const isLocalHostShell = !input.connectionId && input.codexRuntime !== 'wsl'
  const shouldResolveLocalGitBash = isLocalHostShell && input.expectedWslDistro === null
  const resolveLocalShell = (shell: string | undefined) =>
    process.platform === 'win32' && input.gitBashAvailable !== undefined
      ? (resolveAvailableWindowsTerminalShell(shell, input.gitBashAvailable) ?? shell)
      : resolveEffectiveWindowsTerminalShellAsync(shell)
  const effectiveShellOverride =
    shouldResolveLocalGitBash && input.shellOverride !== undefined
      ? await resolveLocalShell(input.shellOverride)
      : input.shellOverride
  const effectiveWindowsShell = shouldResolveLocalGitBash
    ? (effectiveShellOverride ?? (await resolveLocalShell(input.terminalWindowsShell ?? undefined)))
    : (input.shellOverride ?? input.terminalWindowsShell ?? undefined)
  const shell = resolveStartupShell(
    input.codexRuntime === 'wsl' ? 'linux' : process.platform,
    resolveLocalWindowsAgentStartupShell({
      platform: process.platform,
      isRemote: !isLocalHostShell,
      terminalWindowsShell: effectiveWindowsShell
    })
  )
  return { shell, effectiveShellOverride, shouldResolveLocalGitBash }
}
