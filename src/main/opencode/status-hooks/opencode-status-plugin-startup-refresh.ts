import {
  isAgentHookWriteAllowed,
  type AgentHookWriteSettings
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { isAgentStatusHooksEnabledForAgent } from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { openCode2HookService, openCodeHookService } from './hook-service'

// Refresh running OpenCode 2 services on upgrade without waiting for a pane to rewrite the plugin.
export function refreshInstalledOpenCodeStatusPlugins(settings: AgentHookWriteSettings): void {
  if (
    isAgentStatusHooksEnabledForAgent(settings, 'opencode') &&
    isAgentHookWriteAllowed(settings, 'opencode')
  ) {
    openCodeHookService.refreshInstalledPlugins()
  }
  if (
    isAgentStatusHooksEnabledForAgent(settings, 'opencode2') &&
    isAgentHookWriteAllowed(settings, 'opencode2')
  ) {
    openCode2HookService.refreshInstalledPlugins()
  }
}
