import { isAppProfileRuntime } from '../../app-profiles/app-profile'
import type { AgentStatusHooksSettings } from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { isAgentStatusHooksEnabledForAgent } from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { openCode2HookService, openCodeHookService } from './hook-service'

// Refresh running OpenCode 2 services on upgrade without waiting for a pane to rewrite the plugin.
export function refreshInstalledOpenCodeStatusPlugins(settings: AgentStatusHooksSettings): void {
  // OpenCode keeps its folders in the real home, also in a profile; a profile changes none.
  if (isAppProfileRuntime()) {
    return
  }
  for (const [agent, service] of [
    ['opencode', openCodeHookService],
    ['opencode2', openCode2HookService]
  ] as const) {
    if (isAgentStatusHooksEnabledForAgent(settings, agent)) {
      try {
        service.refreshInstalledPlugins(settings?.agentHookAdmission?.version === 3)
      } catch (error) {
        if (settings?.agentHookAdmission?.version !== 3) {
          throw error
        }
        console.warn(`[${agent}] Failed to refresh status plugins:`, error)
      }
    }
  }
}
