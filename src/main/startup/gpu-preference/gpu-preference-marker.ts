import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { durableWriteTempPath, writeFileDurableSync } from '../../filesystem/durable-file-write'
import { bestEffortFsyncDirectorySync } from '../../../shared/secure-storage/secure-file'
import {
  DEFAULT_GPU_PREFERENCE,
  GPU_PREFERENCES,
  isGpuPreferenceSupportedPlatform,
  type GpuPreference
} from '../../../shared/settings/gpu-preference'
import {
  hasMissingProfileStateDatabaseWithRetainedAuthority,
  readActiveProfileId
} from '../network-compatibility/http1-compatibility-profile-state'

/** Chromium picks its GPU before ready, when the settings Store is not loaded; this profile-scoped marker carries the choice there. */

export const GPU_PREFERENCE_MARKER_FILE = 'gpu-preference.json'
const MARKER_SCHEME_VERSION = 1

type GpuPreferenceMarker = {
  schemeVersion: number
  preference: GpuPreference
  profileId: string
}

function markerPath(userDataPath: string): string {
  return join(userDataPath, GPU_PREFERENCE_MARKER_FILE)
}

/** Null means absent, malformed or written for another profile. */
export function parseGpuPreferenceMarker(
  text: string,
  expectedProfileId: string
): GpuPreference | null {
  try {
    const parsed = JSON.parse(text) as Partial<Record<keyof GpuPreferenceMarker, unknown>>
    const preference = GPU_PREFERENCES.find((value) => value === parsed.preference)
    if (
      parsed.schemeVersion !== MARKER_SCHEME_VERSION ||
      preference === undefined ||
      typeof parsed.profileId !== 'string' ||
      parsed.profileId.length === 0 ||
      parsed.profileId !== expectedProfileId
    ) {
      return null
    }
    return preference
  } catch {
    return null
  }
}

export function serializeGpuPreferenceMarker(preference: GpuPreference, profileId: string): string {
  const marker: GpuPreferenceMarker = {
    schemeVersion: MARKER_SCHEME_VERSION,
    preference,
    profileId
  }
  return JSON.stringify(marker)
}

function readGpuPreferenceMarker(userDataPath: string, profileId: string): GpuPreference | null {
  try {
    return parseGpuPreferenceMarker(readFileSync(markerPath(userDataPath), 'utf-8'), profileId)
  } catch {
    return null
  }
}

export function writeGpuPreferenceMarker(
  userDataPath: string,
  preference: GpuPreference,
  profileId: string
): void {
  if (readGpuPreferenceMarker(userDataPath, profileId) === preference) {
    return
  }
  try {
    const targetPath = markerPath(userDataPath)
    writeFileDurableSync(
      durableWriteTempPath(targetPath),
      targetPath,
      serializeGpuPreferenceMarker(preference, profileId)
    )
  } catch (error) {
    // Best effort: a missing marker only means the next launch uses the OS default GPU.
    console.warn('[gpu-preference] Could not write the startup marker:', error)
  }
}

/** Recovery discards the old authority's cached choice; a missing marker launches with the OS default. */
export function invalidateGpuPreferenceMarker(userDataPath: string): void {
  rmSync(markerPath(userDataPath), { force: true })
  bestEffortFsyncDirectorySync(userDataPath)
}

// Null until this process applies a preference; safe-graphics launches never do.
let launchedGpuPreference: GpuPreference | null = null

/** Pre-ready read, remembered as this process's choice; any doubt about the profile's authority falls back to the OS default. */
export function readGpuPreferenceForLaunch(userDataPath: string): GpuPreference {
  const activeProfileId = readActiveProfileId(userDataPath)
  launchedGpuPreference =
    typeof activeProfileId !== 'string' ||
    hasMissingProfileStateDatabaseWithRetainedAuthority(userDataPath, activeProfileId)
      ? DEFAULT_GPU_PREFERENCE
      : (readGpuPreferenceMarker(userDataPath, activeProfileId) ?? DEFAULT_GPU_PREFERENCE)
  return launchedGpuPreference
}

export function getLaunchedGpuPreference(): GpuPreference | null {
  return launchedGpuPreference
}

export function gpuPreferenceChromiumSwitch(
  preference: GpuPreference,
  platform: NodeJS.Platform
): string | null {
  if (!isGpuPreferenceSupportedPlatform(platform)) {
    return null
  }
  switch (preference) {
    case 'low-power':
      return 'force_low_power_gpu'
    case 'high-performance':
      return 'force_high_performance_gpu'
    case 'auto':
      return null
  }
}
