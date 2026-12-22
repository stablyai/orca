import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import {
  CredentialProtectionRefusedError,
  credentialProtectionRefusalMessage,
  isTrustedOsBackedSealing
} from '../../../shared/secure-storage/credential-protection-requirement'
import { PROTECTED_SECRET_SLOT } from '../../credentials/protected-secret-persistence'
import { retireAtRestCommandSettings } from '../../native-chat/agent-session-wire/options/at-rest-command-context'
import { createAgentModelCatalogSettingsExpiry } from '../../native-chat/agent-model-catalog/agent-model-catalog-account-expiry'
import { agentModelCatalogStore } from '../../native-chat/agent-model-catalog/agent-model-catalog-store'
import type { SettingsMutationOperations } from './settings-update'

export function normalizeBooleanSettings(
  updates: Partial<GlobalSettings>,
  sanitizedUpdates: Partial<GlobalSettings>
): void {
  // Normalize at the store boundary so every writer rejects truthy non-booleans.
  if ('keepScreenOn' in updates) {
    sanitizedUpdates.keepScreenOn = updates.keepScreenOn === true
  }
  if ('minimizeToTrayOnClose' in updates) {
    sanitizedUpdates.minimizeToTrayOnClose = updates.minimizeToTrayOnClose === true
  }
  if ('showMenuBarIcon' in updates) {
    sanitizedUpdates.showMenuBarIcon = updates.showMenuBarIcon === true
  }
  if ('linuxTilingWindowMode' in updates) {
    sanitizedUpdates.linuxTilingWindowMode = updates.linuxTilingWindowMode === true
  }
  if ('artifactSharingEnabled' in updates) {
    sanitizedUpdates.artifactSharingEnabled = updates.artifactSharingEnabled === true
  }
}

/**
 * Normalizes the requirement flag, then refuses a new session cookie (a credential save) before
 * state is replaced when OS-backed protection is required without trusted sealing. Malformed
 * input never silently disables an effective requirement; clearing a cookie stays allowed.
 * Restoring the cookie the retained sealed blob already holds (Cancel of a refused
 * replacement) is not a new save and needs no trusted sealing.
 */
export function guardRequireOsBackedCookieSave(
  current: GlobalSettings,
  updates: Partial<GlobalSettings>,
  sanitized: Partial<GlobalSettings>,
  retainedCookiePlaintext?: string
): void {
  if ('requireOsBackedCredentialProtection' in updates) {
    sanitized.requireOsBackedCredentialProtection =
      typeof updates.requireOsBackedCredentialProtection === 'boolean'
        ? updates.requireOsBackedCredentialProtection
        : current.requireOsBackedCredentialProtection === true
  }
  const cookie = sanitized.opencodeSessionCookie
  if (
    typeof cookie !== 'string' ||
    !cookie ||
    cookie === current.opencodeSessionCookie ||
    cookie === retainedCookiePlaintext
  ) {
    return
  }
  const required =
    sanitized.requireOsBackedCredentialProtection === true ||
    (!('requireOsBackedCredentialProtection' in sanitized) &&
      current.requireOsBackedCredentialProtection === true)
  if (required && !isTrustedOsBackedSealing()) {
    throw new CredentialProtectionRefusedError(
      credentialProtectionRefusalMessage('the secret store does not report OS-keychain sealing')
    )
  }
}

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
