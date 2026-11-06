import {
  resolveInstalledAgentTerminalCommand,
  resolvesInstalledAgentCommand
} from '../../../runtime/terminal/launch/installed-agent-command-resolution'
import { resolveStartupShell } from '../../../../shared/agent-launch/startup/tui-agent-startup-shell'
import {
  resolveAvailableWindowsTerminalShell,
  resolveLocalWindowsAgentStartupShell
} from '../../../../shared/shell/launch/windows-terminal-shell'
import { resolveEffectiveWindowsTerminalShellAsync } from '../../../pty/shell-startup/git-bash'
import type { PtyIpcSpawnState } from './spawn-state'

/** Points a renderer-requested agent launch at the command name installed on the spawn host. */
export async function preparePtyIpcInstalledAgentCommand(ctx: PtyIpcSpawnState): Promise<void> {
  // Adopted owners and pane launch plans already determine their own runtime command.
  if (
    ctx.preAdoptedStablePane ||
    ctx.paneAgentLaunch ||
    !resolvesInstalledAgentCommand(ctx.args.launchAgent)
  ) {
    return
  }
  const connectionId = ctx.args.connectionId
  const isWsl = ctx.codexSelectionTarget.runtime === 'wsl'
  const platform = connectionId || isWsl ? 'linux' : process.platform
  const effectiveWindowsShell =
    !connectionId && !isWsl && ctx.expectedWslDistro === null
      ? ctx.gitBashAvailable !== undefined
        ? (resolveAvailableWindowsTerminalShell(ctx.effectiveShellOverride, ctx.gitBashAvailable) ??
          ctx.effectiveShellOverride)
        : await resolveEffectiveWindowsTerminalShellAsync(ctx.effectiveShellOverride)
      : ctx.effectiveShellOverride
  const launch = await resolveInstalledAgentTerminalCommand(
    {
      launchAgent: ctx.args.launchAgent,
      command: ctx.launchCommand,
      launchConfig: ctx.effectiveLaunchConfig
    },
    {
      connectionId,
      context: connectionId ? undefined : { wslDistro: ctx.expectedWslDistro, wslDefault: isWsl },
      shell: resolveStartupShell(
        platform,
        resolveLocalWindowsAgentStartupShell({
          platform,
          isRemote: Boolean(connectionId),
          terminalWindowsShell: effectiveWindowsShell
        })
      )
    }
  )
  ctx.launchCommand = launch.command
  ctx.effectiveLaunchConfig = launch.launchConfig
}
