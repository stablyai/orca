import type { AgentStatusHooksSettings } from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { isAgentStatusHooksEnabledForAgent } from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { captureAgentHookLaunch } from '../../agent-hooks/installation/agent-hook-launch-state'
import { isHookStartupQuitting } from '../../agent-hooks/installation/agent-hook-birth-proof'
import { openCode2HookService, openCodeHookService } from './hook-service'

// Refresh running OpenCode 2 services on upgrade without waiting for a pane to rewrite the plugin.
export async function refreshInstalledOpenCodeStatusPlugins(
  settings: AgentStatusHooksSettings,
  isQuitting: () => boolean = isHookStartupQuitting
): Promise<void> {
  const services = [
    ['opencode', openCodeHookService],
    ['opencode2', openCode2HookService]
  ] as const
  await Promise.all(
    services.map(async ([agent, service]) => {
      if (isAgentStatusHooksEnabledForAgent(settings, agent)) {
        const current = captureAgentHookLaunch(agent)
        try {
          await service.refreshInstalledPlugins(() => !isQuitting() && current())
        } catch (error) {
          if (settings?.agentHookAdmission?.version !== 3) {
            throw error
          }
          console.warn(`[${agent}] Failed to refresh status plugins:`, error)
        }
      }
    })
  )
}
