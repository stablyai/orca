import type { Store } from '../persistence/loading-store/store'
import { agentCliUpdateSettingsForMode } from '../../shared/updater/agent-cli-update-mode'

// Why: Orca updates agent CLIs by itself unless a choice is saved, which could change a CLI under a running agent.
export function saveQuiboAgentCliUpdateDefault(
  store: Pick<Store, 'getSettings' | 'updateSettings'>
): void {
  const { agentCliUpdateMode, checkAgentCliUpdates } = store.getSettings()
  if (agentCliUpdateMode === undefined && checkAgentCliUpdates !== false) {
    store.updateSettings(agentCliUpdateSettingsForMode('remind'), { notifyListeners: true })
  }
}
