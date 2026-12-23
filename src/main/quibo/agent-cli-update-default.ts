import type { Store } from '../persistence/loading-store/store'
import { agentCliUpdateSettingsForMode } from '../../shared/updater/agent-cli-update-mode'

// Why: Orca updates agent CLIs by itself unless a choice is saved, which could change a CLI under a running agent.
export function saveQuiboAgentCliUpdateDefault(
  store: Pick<Store, 'getSettings' | 'updateSettings'>
): void {
  // Orca's startup test passes a store without settings; no settings means no default to save.
  const settings: Partial<ReturnType<Store['getSettings']>> | undefined = store.getSettings()
  if (!settings) {
    return
  }
  const { agentCliUpdateMode, checkAgentCliUpdates } = settings
  if (agentCliUpdateMode === undefined && checkAgentCliUpdates !== false) {
    store.updateSettings(agentCliUpdateSettingsForMode('remind'), { notifyListeners: true })
  }
}
