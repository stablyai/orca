import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { StoredWebRuntimeEnvironment } from '../../pairing/web-runtime-environment'
import { webRuntimeState } from '../../runtime/client/web-runtime-session'

export function zcodePlanSiteOwner(environment: StoredWebRuntimeEnvironment | null): string | null {
  return environment
    ? JSON.stringify([environment.id, environment.pairingRevision ?? environment.createdAt])
    : null
}

export function settingsForZcodePlanSiteOwner(
  settings: GlobalSettings,
  environment: StoredWebRuntimeEnvironment | null
): GlobalSettings {
  const owner = zcodePlanSiteOwner(environment)
  const owned = Boolean(owner && owner === webRuntimeState.zcodePlanSiteRuntimeOwner)
  return {
    ...settings,
    zcodePlanSite: owned ? (webRuntimeState.zcodePlanSiteRuntimeValue ?? undefined) : undefined,
    zcodePlanKeyUsageOnly: owned
      ? (webRuntimeState.zcodePlanKeyUsageOnlyRuntimeValue ?? false)
      : false
  }
}
