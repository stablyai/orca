import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { PROTECTED_SECRET_SLOT } from '../../credentials/protected-secret-persistence'
import { retireAtRestCommandSettings } from '../../native-chat/agent-session-wire/options/at-rest-command-context'
import { createAgentModelCatalogSettingsExpiry } from '../../native-chat/agent-model-catalog/agent-model-catalog-account-expiry'
import { agentModelCatalogStore } from '../../native-chat/agent-model-catalog/agent-model-catalog-store'
import type { SettingsMutationOperations } from './settings-update'

export function publishSettingsUpdate(
  operations: SettingsMutationOperations,
  updates: Partial<GlobalSettings>,
  sanitizedUpdates: Partial<GlobalSettings>,
  previousSettings: GlobalSettings,
  options: { notifyListeners?: boolean; originWebContentsId?: number }
): void {
  if ('opencodeSessionCookie' in updates && !updates.opencodeSessionCookie) {
    operations.removeRetainedBlob(PROTECTED_SECRET_SLOT.opencodeSessionCookie)
  }
  if ('httpProxyUrl' in updates && !updates.httpProxyUrl) {
    operations.removeRetainedBlob(PROTECTED_SECRET_SLOT.httpProxyUrl)
  }
  if ('matterToken' in updates && !updates.matterToken) {
    operations.removeRetainedBlob(PROTECTED_SECRET_SLOT.matterToken)
  }
  if (
    !Object.is(
      previousSettings.localWindowsRuntimeDefault,
      operations.state.settings.localWindowsRuntimeDefault
    )
  ) {
    for (const repoId of new Set(operations.state.repos.map(({ id }) => id))) {
      operations.bumpLocalWorktreeScanGeneration(repoId)
    }
  }
  // Turning off a previously enabled rail must not make the profile eligible for its intro.
  if (previousSettings.experimentalAppRail && sanitizedUpdates.experimentalAppRail === false) {
    operations.state.ui = { ...operations.state.ui, appRailIntroSeen: true }
  }
  operations.scheduleSave()
  const previousEntries = new Map(Object.entries(previousSettings))
  const currentEntries = new Map(Object.entries(operations.state.settings))
  const changedUpdates = Object.fromEntries(
    Object.keys(sanitizedUpdates)
      .filter((key) => !Object.is(previousEntries.get(key), currentEntries.get(key)))
      .map((key) => [key, currentEntries.get(key)])
  )
  createAgentModelCatalogSettingsExpiry(agentModelCatalogStore, previousSettings)(
    changedUpdates,
    operations.state.settings
  )
  retireAtRestCommandSettings(Object.keys(changedUpdates))
  if (options.notifyListeners === true && Object.keys(changedUpdates).length > 0) {
    operations.notifySettingsChanged(changedUpdates, options.originWebContentsId)
  }
}
