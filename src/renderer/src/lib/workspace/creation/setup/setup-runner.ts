import {
  buildSetupRunnerCommand as buildSharedSetupRunnerCommand,
  getSetupRunnerCommandPlatformForPath
} from '../../../../../../shared/agent-launch/startup/setup-runner-command'
import type { SetupRunnerShell } from '../../../../../../shared/agent-launch/startup/setup-runner-command'
import { buildObservedSetupCommand } from '../../../../../../shared/agent-launch/startup/observed-setup-command'

function setupRunnerPlatform(runnerScriptPath: string): 'windows' | 'posix' {
  // Choose shell by runner path flavor, not renderer OS; it may live on remote/WSL storage.
  return getSetupRunnerCommandPlatformForPath(
    runnerScriptPath,
    navigator.userAgent.includes('Windows') ? 'windows' : 'posix'
  )
}

export function buildSetupRunnerCommand(
  runnerScriptPath: string,
  shell?: SetupRunnerShell
): string {
  return buildSharedSetupRunnerCommand(
    runnerScriptPath,
    setupRunnerPlatform(runnerScriptPath),
    shell
  )
}

/** The setup runner that prints its exit status under `completionToken` so main can see it finish. */
export function buildObservedSetupRunnerCommand(
  runnerScriptPath: string,
  completionToken: string,
  shell?: SetupRunnerShell
): { command: string; env?: Record<string, string> } {
  return buildObservedSetupCommand(
    runnerScriptPath,
    setupRunnerPlatform(runnerScriptPath),
    completionToken,
    shell
  )
}
