import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { getClaudeAgentViewService } from '../../claude/agent-view/agent-view-service'
import type { Store } from '../../persistence/loading-store/store'

export function observeProviderAccountSettings(
  store: Store,
  applySettings: Parameters<Store['onSettingsChanged']>[0]
): () => void {
  const agentView = getClaudeAgentViewService()
  void agentView.reconcile(store.getSettings())
  return store.onSettingsChanged((updates, settings) => {
    void agentView.reconcile(settings)
    applySettings(updates, settings)
  })
}

// Settings that change which account or binary a new chat's agent runs under.
const MODEL_CATALOG_ACCOUNT_SETTINGS = [
  'activeCodexManagedAccountId',
  'activeCodexManagedAccountIdsByRuntime',
  'codexManagedAccounts',
  'activeClaudeManagedAccountId',
  'activeClaudeManagedAccountIdsByRuntime',
  'claudeManagedAccounts',
  'agentDefaultEnv',
  'agentCmdOverrides'
] as const

export function affectsAccountCatalog(updates: Partial<GlobalSettings>): boolean {
  return MODEL_CATALOG_ACCOUNT_SETTINGS.some((key) => key in updates)
}
