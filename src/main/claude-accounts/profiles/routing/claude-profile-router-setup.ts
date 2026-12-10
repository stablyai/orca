import { getClaudeAgentViewService } from '../../../claude/agent-view/agent-view-service'
import { probeRecentClaudeCliVersion } from '../../../claude/cli-capabilities/claude-hook-event-versions'
import { isAgentStatusHooksEnabledForAgent } from '../../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { ClaudeProfileDescriptor } from '../claude-profile-paths'
import type { ClaudeProfileSetupReport } from '../setup/claude-profile-setup'
import type { ClaudeProfileSetupJob } from '../setup/claude-profile-setup-worker'

/** One account folder's setup for the router: hooks when enabled, then the agent view. The router
 *  passes the CLI lookup and the setup worker, so their blocking reads stay charged to it. */
export async function runRouterProfileSetup(input: {
  dataRoot: string
  profile: ClaudeProfileDescriptor
  userHome: string
  userConfigDir: string | undefined
  settings: Pick<GlobalSettings, 'agentStatusHooksEnabled' | 'disabledTuiAgents'>
  claudeCommand: () => string
  runSetup: (job: ClaudeProfileSetupJob) => Promise<ClaudeProfileSetupReport>
}): Promise<ClaudeProfileSetupReport> {
  const { dataRoot, profile } = input
  const hooks = isAgentStatusHooksEnabledForAgent(input.settings, 'claude')
  const claudeVersion = hooks ? await probeRecentClaudeCliVersion(input.claudeCommand()) : null
  const report = await input.runSetup({
    dataRoot,
    profile,
    userHome: input.userHome,
    userConfigDir: input.userConfigDir,
    hooks,
    claudeVersion: claudeVersion ?? undefined
  })
  if (report.outcome === 'prepared') {
    await getClaudeAgentViewService(dataRoot).prepareProfile(profile.home)
  }
  if (report.outcome === 'refused' || report.warnings.length > 0) {
    console.warn('[claude-profile] Account setup was incomplete:', report)
  }
  return report
}
