import { getAppEnvironment, hasAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import type { BotAgent } from '../../shared/bot-types'
import { ORCA_CLI_SHELL_LAUNCHER } from '../../shared/cli/orca-cli-display-command'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { thisAppOrcaCliLauncher as resolveAppOrcaCliLauncher } from '../cli/launchers/this-app-orca-cli-launcher'

// Windows shells don't expand the launcher's form.
export const DEFAULT_BOT_ORCA_CLI = process.platform === 'win32' ? 'orca' : ORCA_CLI_SHELL_LAUNCHER

// One plain shell word: no quoting, expansion, glob or control character the shell would change.
const PLAIN_LAUNCHER_PATH = /^\/[A-Za-z0-9._/:=@,+-]+$/

export type BotSessionLocation = {
  executionHostId?: string
  wslDistro?: string | null
}

function isLocalExecutionLocation(location: BotSessionLocation | undefined): boolean {
  if (!location) {
    return true
  }
  return (
    (location.executionHostId ?? LOCAL_EXECUTION_HOST_ID) === LOCAL_EXECUTION_HOST_ID &&
    (location.wslDistro ?? null) === null
  )
}

export function appOrcaCliLauncher(): string | null {
  return hasAppEnvironment()
    ? resolveAppOrcaCliLauncher(getAppEnvironment().getPath('userData'))
    : null
}

/** The app's launcher path when a shell passes it as one plain word; null otherwise. */
export function plainOrcaCliLauncherPath(path: string | null): string | null {
  return path !== null && PLAIN_LAUNCHER_PATH.test(path) ? path : null
}

/** Codex splits plain words as its command, so local Codex on macOS/Linux gets the launcher unquoted when it can; every other agent keeps the expansion. */
export function botOrcaCliCommand(agent: BotAgent, location?: BotSessionLocation): string {
  if (agent !== 'codex' || process.platform === 'win32' || !isLocalExecutionLocation(location)) {
    return DEFAULT_BOT_ORCA_CLI
  }
  return plainOrcaCliLauncherPath(appOrcaCliLauncher()) ?? DEFAULT_BOT_ORCA_CLI
}
