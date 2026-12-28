import { getSetupRunnerCommandPlatformForPath } from '../../../../../../shared/agent-launch/startup/setup-runner-command'
import type { SetupRunnerShell } from '../../../../../../shared/agent-launch/startup/setup-runner-command'
import { buildObservedSetupCommand } from '../../../../../../shared/agent-launch/startup/observed-setup-command'

/** The setup runner that prints its exit status under `completionToken` so main can see it finish. */
export function buildObservedSetupRunnerCommand(
  runnerScriptPath: string,
  completionToken: string,
  shell?: SetupRunnerShell
): { command: string; env?: Record<string, string> } {
  return buildObservedSetupCommand(
    runnerScriptPath,
    getSetupRunnerCommandPlatformForPath(
      runnerScriptPath,
      navigator.userAgent.includes('Windows') ? 'windows' : 'posix'
    ),
    completionToken,
    shell
  )
}
