import type { Store } from '../../persistence/loading-store/store'
import { isHookStartupQuitting } from '../../agent-hooks/installation/agent-hook-birth-proof'
import { isAgentStatusHooksEnabledForAgent } from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import type { ManagedHookDetectionSettings } from '../../agent-hooks/installation/managed-hook-detection-commands'
import { openCode2HookService, openCodeHookService } from './hook-service'

// Refresh running OpenCode 2 services on upgrade without waiting for a pane to rewrite the plugin.
export function refreshInstalledOpenCodeStatusPlugins(
  settings: ManagedHookDetectionSettings
): void {
  if (isAgentStatusHooksEnabledForAgent(settings, 'opencode')) {
    openCodeHookService.refreshInstalledPlugins()
  }
  if (isAgentStatusHooksEnabledForAgent(settings, 'opencode2')) {
    openCode2HookService.refreshInstalledPlugins()
  }
}

export function refreshOpenCodeStatusPluginsAfterAdmission(
  store: Pick<Store, 'getSettings' | 'onSettingsChanged' | 'isWritesFrozen'>,
  proof: Promise<void> | null
): void | Promise<void> {
  if (proof) {
    return proof.then(() => {
      if (!isHookStartupQuitting(store)) {
        refreshOpenCodeStatusPluginsAfterAdmission(store, null)
      }
    })
  }
  const settings = store.getSettings()
  const admission = settings.agentHookAdmission
  if (admission?.version !== 3 || admission.phase !== 'waiting') {
    refreshInstalledOpenCodeStatusPlugins(settings)
    return
  }
  const unsubscribe = store.onSettingsChanged((updates, current) => {
    if (!('agentHookAdmission' in updates)) {
      return
    }
    const next = current.agentHookAdmission
    if (next?.version === 3 && next.phase === 'waiting') {
      return
    }
    unsubscribe()
    if (!isHookStartupQuitting(store)) {
      refreshInstalledOpenCodeStatusPlugins(current)
    }
  })
}
