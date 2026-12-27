import type { PtyPaneStartup } from './pty-pane-startup'

import type { ColdRestoreAgentResumeStartup, PendingStartupCommand } from './fresh-spawn-types'

export function toProcessExitStartup(
  startup: PtyPaneStartup | PendingStartupCommand | ColdRestoreAgentResumeStartup
): PtyPaneStartup {
  return startup && 'launchConfig' in startup && 'agent' in startup
    ? {
        command: startup.command,
        env: startup.env,
        launchConfig: startup.launchConfig,
        resumeProviderSession: startup.resumeProviderSession,
        launchToken: startup.launchToken,
        launchAgent: startup.agent,
        showSessionRestoredBanner: true
      }
    : startup
}
