import { getClaudeAgentViewService } from '../../../claude/agent-view/agent-view-service'
import { probeRecentClaudeCliVersion } from '../../../claude/cli-capabilities/claude-hook-event-versions'
import { resolveClaudeCommand } from '../../../codex-cli/command'
import { isAgentStatusHooksEnabledForAgent } from '../../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { ClaudeProfileDescriptor } from '../claude-profile-paths'
import type { ClaudeProfileSetupReport } from '../setup/claude-profile-setup'
import { runClaudeProfileSetupInWorker } from '../setup/claude-profile-setup-worker'

/** One account folder's setup for the router: hooks when enabled, then the agent view. */
export async function runRouterProfileSetup(input: {
  dataRoot: string
  profile: ClaudeProfileDescriptor
  userHome: string
  userConfigDir: string | undefined
  settings: Pick<GlobalSettings, 'agentStatusHooksEnabled' | 'disabledTuiAgents'>
  runSetup?: typeof runClaudeProfileSetupInWorker
}): Promise<ClaudeProfileSetupReport> {
  const { dataRoot, profile } = input
  const hooks = isAgentStatusHooksEnabledForAgent(input.settings, 'claude')
  const claudeVersion = hooks ? await probeRecentClaudeCliVersion(resolveClaudeCommand()) : null
  const report = await (input.runSetup ?? runClaudeProfileSetupInWorker)({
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
