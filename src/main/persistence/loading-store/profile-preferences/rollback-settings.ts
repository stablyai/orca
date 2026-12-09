import { retireAtRestCommandSettings } from '../../../native-chat/agent-session-wire/options/at-rest-command-context'
import { createAgentModelCatalogSettingsExpiry } from '../../../native-chat/agent-model-catalog/agent-model-catalog-account-expiry'
import { agentModelCatalogStore } from '../../../native-chat/agent-model-catalog/agent-model-catalog-store'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'

export function rollbackSettings(
  state: Pick<PersistedState, 'settings'>,
  previous: GlobalSettings,
  next: GlobalSettings,
  updateKeys: Set<string>
): void {
  const previousEntries = new Map(Object.entries(previous))

  const currentEntries = new Map(Object.entries(state.settings))
  const nextEntries = new Map(Object.entries(next))
  const restoredUpdates: Record<string, unknown> = Object.fromEntries(
    Object.entries(previous).filter(
      ([key]) => updateKeys.has(key) && Object.is(currentEntries.get(key), nextEntries.get(key))
    )
  )
  const restoredSettings = { ...state.settings, ...restoredUpdates }
  for (const key of updateKeys) {
    if (!previousEntries.has(key) && Object.is(currentEntries.get(key), nextEntries.get(key))) {
      Reflect.deleteProperty(restoredSettings, key)
      restoredUpdates[key] = undefined
    }
  }
  createAgentModelCatalogSettingsExpiry(agentModelCatalogStore, state.settings)(
    restoredUpdates,
    restoredSettings
  )
  state.settings = restoredSettings
  retireAtRestCommandSettings(updateKeys)
}
