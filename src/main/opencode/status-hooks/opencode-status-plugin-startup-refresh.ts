import type { AgentStatusHooksSettings } from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { isAgentStatusHooksEnabledForAgent } from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { openCode2HookService, openCodeHookService } from './hook-service'

// Refresh running OpenCode 2 services on upgrade without waiting for a pane to rewrite the plugin.
export function refreshInstalledOpenCodeStatusPlugins(settings: AgentStatusHooksSettings): void {
  for (const [agent, service] of [
    ['opencode', openCodeHookService],
    ['opencode2', openCode2HookService]
  ] as const) {
    if (isAgentStatusHooksEnabledForAgent(settings, agent)) {
      // The admission pass already checks the default directory and each copy.
      if (settings?.agentHookAdmission?.version === 3) {
        service.refreshLegacySharedPlugin()
      } else {
        service.refreshInstalledPlugins()
      }
    }
  }
}
