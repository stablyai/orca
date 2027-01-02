import { syncCustomCliProcessConfigs } from '#shared/agent-status/process/custom-cli-process-registry'
import type { GlobalSettings } from '#shared/settings/global-settings-types'

export function bindCustomCliAgentsStore(
  store: {
    getSettings(): Pick<GlobalSettings, 'customCliAgents'>
    onSettingsChanged?(
      listener: (updates: Partial<GlobalSettings>, settings: GlobalSettings) => void
    ): () => void
  } | null
): () => void {
  if (!store) {
    return () => {}
  }
  syncCustomCliProcessConfigs(store.getSettings().customCliAgents)
  return (
    store.onSettingsChanged?.((updates, settings) => {
      if ('customCliAgents' in updates) {
        syncCustomCliProcessConfigs(settings.customCliAgents)
      }
    }) ?? (() => {})
  )
}
