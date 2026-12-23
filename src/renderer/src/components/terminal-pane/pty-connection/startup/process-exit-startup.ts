import type { PtyPaneStartup } from './pty-pane-startup'
import type { ColdRestoreAgentResumeStartup, PendingStartupCommand } from './fresh-spawn-types'
import { isColdRestoreStartup } from './pane-resume-record'

export function toProcessExitStartup(
  startup: PendingStartupCommand | ColdRestoreAgentResumeStartup | null
): PtyPaneStartup {
  return isColdRestoreStartup(startup)
    ? {
        command: startup.command,
        env: startup.env,
        ...(startup.launchConfig ? { launchConfig: startup.launchConfig } : {}),
        resumeProviderSession: startup.resumeProviderSession,
        launchToken: startup.launchToken,
        launchAgent: startup.agent,
        showSessionRestoredBanner: true
      }
    : startup
}
