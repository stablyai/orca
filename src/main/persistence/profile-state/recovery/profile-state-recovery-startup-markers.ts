import { readFileSync } from 'node:fs'
import type { ProfileStateExportsResult } from '../../../../shared/orca-profiles/profile-state-recovery-command'
import { getActiveProfileStateLocation } from '../offline-access/profile-state-active-location'
import { readProfileStateDomain } from '../documents/profile-state-domain-reader'
import { isRecord } from '../documents/profile-state-document-validation'
import {
  invalidateHttp1CompatibilityMarker,
  writeHttp1CompatibilityMarker
} from '../../../startup/network-compatibility/http1-compatibility-marker'
import {
  invalidateGpuPreferenceMarker,
  writeGpuPreferenceMarker
} from '../../../startup/gpu-preference/gpu-preference-marker'
import { normalizeGpuPreference } from '../../../../shared/settings/gpu-preference'

function isActiveProfile(userDataPath: string, profileId: string): boolean {
  return getActiveProfileStateLocation(userDataPath)?.profileId === profileId
}

export function syncHttp1CompatibilityMarkerFromDatabase(
  userDataPath: string,
  result: ProfileStateExportsResult
): void {
  const settings = readProfileStateDomain(result.databaseFile, result.profileId, 'settings')
  if (settings.kind !== 'unreadable') {
    const values = settings.kind === 'value' && isRecord(settings.value) ? settings.value : {}
    writeStartupMarkers(userDataPath, values, result.profileId)
  }
}

/**
 * Pre-ready markers cache these settings for the next launch; restored settings must replace them.
 * The HTTP/1 marker holds only the active profile. The GPU marker keeps an entry per profile, so a
 * recovered inactive profile refreshes its own entry too.
 */
function writeStartupMarkers(
  userDataPath: string,
  settings: Record<string, unknown>,
  profileId: string
): void {
  if (isActiveProfile(userDataPath, profileId)) {
    writeHttp1CompatibilityMarker(
      userDataPath,
      settings.electronHttp1CompatibilityMode === true,
      profileId
    )
  }
  writeGpuPreferenceMarker(userDataPath, normalizeGpuPreference(settings.gpuPreference), profileId)
}

export function syncHttp1CompatibilityMarkerAfterRollback(
  userDataPath: string,
  dataFile: string,
  profileId: string
): void {
  let settings: Record<string, unknown> = {}
  try {
    const parsed: unknown = JSON.parse(readFileSync(dataFile, 'utf8'))
    if (isRecord(parsed) && isRecord(parsed.settings)) {
      settings = parsed.settings
    }
  } catch {
    // Keep the markers absent so startup reads the restored JSON.
    return
  }
  writeStartupMarkers(userDataPath, settings, profileId)
}

export function invalidateActiveProfileMarker(userDataPath: string, profileId: string): void {
  if (isActiveProfile(userDataPath, profileId)) {
    invalidateHttp1CompatibilityMarker(userDataPath)
  }
  invalidateGpuPreferenceMarker(userDataPath, profileId)
}
