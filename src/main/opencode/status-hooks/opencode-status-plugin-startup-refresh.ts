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
        return refreshOpenCodeStatusPluginsAfterAdmission(store, null)
      }
    })
  }
  const settings = store.getSettings()
  const admission = settings.agentHookAdmission
  if (admission?.version !== 3) {
    refreshInstalledOpenCodeStatusPlugins(settings)
    return
  }
  if (admission.phase !== 'waiting') {
    refreshAdmittedPlugins(settings)
    return
  }
  return new Promise<void>((resolve) => {
    const unsubscribe = store.onSettingsChanged((updates, current) => {
      const next = current.agentHookAdmission
      if (!('agentHookAdmission' in updates) || (next?.version === 3 && next.phase === 'waiting')) {
        return
      }
      unsubscribe()
      setImmediate(resolve)
    })
  }).then(() => {
    if (!isHookStartupQuitting(store)) {
      refreshAdmittedPlugins(store.getSettings())
    }
  })
}

function refreshAdmittedPlugins(settings: ManagedHookDetectionSettings): void {
  for (const [agent, service] of [
    ['opencode', openCodeHookService],
    ['opencode2', openCode2HookService]
  ] as const) {
    if (isAgentStatusHooksEnabledForAgent(settings, agent)) {
      try {
        service.refreshInstalledPlugins()
      } catch (error) {
        console.warn(`[${agent}] Failed to refresh status plugins:`, error)
      }
    }
  }
}
