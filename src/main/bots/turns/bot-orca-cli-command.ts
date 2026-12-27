// How a bot's instructions name this app's Orca CLI, and how Look around reads that name back.
import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { ORCA_CLI_SHELL_LAUNCHER } from '../../../shared/cli/orca-cli-display-command'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { thisAppOrcaCliLauncher } from '../../cli/launchers/this-app-orca-cli-launcher'
import { BOT_CLI_PREFIX, PLAIN_WORD } from '../look-around/bot-look-around-shell-syntax'

// Windows shells don't expand the launcher's form.
export const BOT_ORCA_CLI = process.platform === 'win32' ? 'orca' : ORCA_CLI_SHELL_LAUNCHER

export type BotSessionPlace = Partial<
  Pick<AgentSessionRecord['location'], 'executionHostId' | 'wslDistro'>
>

/** This app's launcher when a POSIX shell takes its path as one plain word. */
function plainLauncherPath(): string | null {
  if (process.platform === 'win32' || !hasAppEnvironment()) {
    return null
  }
  const launcher = thisAppOrcaCliLauncher(getAppEnvironment().getPath('userData'))
  return launcher?.startsWith('/') && PLAIN_WORD.test(launcher) ? launcher : null
}

/** Codex's command rules can't split a line whose program is quoted or expanded, so its local
 *  sessions get the plain path when there is one. */
export function botOrcaCliCommand(
  agent: string | undefined,
  place: BotSessionPlace | undefined
): string {
  const local = place?.executionHostId === LOCAL_EXECUTION_HOST_ID && !place.wslDistro
  return (agent === 'codex' && local && plainLauncherPath()) || BOT_ORCA_CLI
}

/** `command` with either name a bot is given for this app's CLI read as `orca`. Any other path,
 *  however like the launcher's, stays as written. */
export function withBareOrcaName(command: string): string {
  if (command.startsWith(BOT_CLI_PREFIX)) {
    return `orca ${command.slice(BOT_CLI_PREFIX.length)}`
  }
  const launcher = plainLauncherPath()
  return launcher && command.startsWith(`${launcher} `)
    ? `orca${command.slice(launcher.length)}`
    : command
}
