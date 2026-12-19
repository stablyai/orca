import {
  isAgentHookInstallAllowed,
  type AgentHookConsentGlobalSettings
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { isAgentStatusHooksEnabledForAgent } from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import type { ManagedHookDetectionSettings } from '../../agent-hooks/installation/managed-hook-detection-commands'
import { openCode2HookService, openCodeHookService } from './hook-service'

// Refresh running OpenCode 2 services on upgrade without waiting for a pane to rewrite the plugin.
export function refreshInstalledOpenCodeStatusPlugins(
  settings: ManagedHookDetectionSettings & AgentHookConsentGlobalSettings,
  consentActive?: boolean
): void {
  if (isAgentStatusHooksEnabledForAgent(settings, 'opencode')) {
    openCodeHookService.refreshInstalledPlugins(
      isAgentHookInstallAllowed(settings, 'opencode', consentActive)
        ? undefined
        : { allowCanonicalConfigWrite: false }
    )
  }
  if (isAgentStatusHooksEnabledForAgent(settings, 'opencode2')) {
    openCode2HookService.refreshInstalledPlugins(
      isAgentHookInstallAllowed(settings, 'opencode2', consentActive)
        ? undefined
        : { allowCanonicalConfigWrite: false }
    )
  }
}
