import { readFileSync, rmSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { durableWriteTempPath, writeFileDurableSync } from '../../filesystem/durable-file-write'
import { bestEffortFsyncDirectorySync } from '#shared/secure-storage/secure-file'
import {
  DEFAULT_GPU_PREFERENCE,
  GPU_PREFERENCES,
  isGpuPreferenceSupportedPlatform,
  type GpuPreference
} from '#shared/settings/gpu-preference'
import { isPlainRecord } from '#shared/validation/plain-record'
import {
  hasMissingProfileStateDatabaseWithRetainedAuthority,
  lostProfileStateDatabaseKeepsAuthority,
  readActiveProfileId
} from '../network-compatibility/http1-compatibility-profile-state'

/**
 * Chromium picks its GPU before ready, when the settings Store is not loaded; this marker carries
 * each profile's choice there. It is install-wide, so it keeps one entry per profile: a profile
 * switch relaunches into the destination profile, which must find its own choice.
 */

export const GPU_PREFERENCE_MARKER_FILE = 'gpu-preference.json'
const MARKER_SCHEME_VERSION = 2
/** v1 held a single profile's entry; still read so an upgrade keeps the choice. */
const SINGLE_PROFILE_MARKER_SCHEME_VERSION = 1

export type GpuPreferenceMarkerEntries = ReadonlyMap<string, GpuPreference>

function markerPath(userDataPath: string): string {
  return join(userDataPath, GPU_PREFERENCE_MARKER_FILE)
}

function toGpuPreference(value: unknown): GpuPreference | undefined {
  return GPU_PREFERENCES.find((preference) => preference === value)
}

/** Every valid profile entry; empty when the marker is absent or malformed. */
export function parseGpuPreferenceMarkerEntries(text: string): Map<string, GpuPreference> {
  const entries = new Map<string, GpuPreference>()
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return entries
  }
  if (!isPlainRecord(parsed)) {
    return entries
  }
  if (parsed.schemeVersion === SINGLE_PROFILE_MARKER_SCHEME_VERSION) {
    const preference = toGpuPreference(parsed.preference)
    if (preference !== undefined && typeof parsed.profileId === 'string' && parsed.profileId) {
      entries.set(parsed.profileId, preference)
    }
    return entries
  }
  if (parsed.schemeVersion !== MARKER_SCHEME_VERSION || !isPlainRecord(parsed.preferences)) {
    return entries
  }
  for (const [profileId, value] of Object.entries(parsed.preferences)) {
    const preference = toGpuPreference(value)
    if (profileId && preference !== undefined) {
      entries.set(profileId, preference)
    }
  }
  return entries
}

/** Null means absent, malformed or holding no entry for this profile. */
export function parseGpuPreferenceMarker(
  text: string,
  expectedProfileId: string
): GpuPreference | null {
  return parseGpuPreferenceMarkerEntries(text).get(expectedProfileId) ?? null
}

export function serializeGpuPreferenceMarker(entries: GpuPreferenceMarkerEntries): string {
  return JSON.stringify({
    schemeVersion: MARKER_SCHEME_VERSION,
    preferences: Object.fromEntries(entries)
  })
}

function readGpuPreferenceMarkerEntries(userDataPath: string): Map<string, GpuPreference> {
  try {
    return parseGpuPreferenceMarkerEntries(readFileSync(markerPath(userDataPath), 'utf-8'))
  } catch {
    return new Map()
  }
}

/** What `readGpuPreferenceForLaunch` will answer once this profile is active, read without blocking. */
export async function readProfileLaunchGpuPreference(
  userDataPath: string,
  profileId: string
): Promise<GpuPreference> {
  if (await lostProfileStateDatabaseKeepsAuthority(userDataPath, profileId)) {
    return DEFAULT_GPU_PREFERENCE
  }
  try {
    const text = await readFile(markerPath(userDataPath), 'utf-8')
    return parseGpuPreferenceMarker(text, profileId) ?? DEFAULT_GPU_PREFERENCE
  } catch {
    return DEFAULT_GPU_PREFERENCE
  }
}

/** Empty only when the marker is missing; an existing but unreadable marker throws, so no caller overwrites other profiles' entries. */
function readGpuPreferenceMarkerEntriesForUpdate(userDataPath: string): Map<string, GpuPreference> {
  try {
    return parseGpuPreferenceMarkerEntries(readFileSync(markerPath(userDataPath), 'utf-8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return new Map()
    }
    throw error
  }
}

function writeGpuPreferenceMarkerEntries(
  userDataPath: string,
  entries: GpuPreferenceMarkerEntries
): void {
  const targetPath = markerPath(userDataPath)
  writeFileDurableSync(
    durableWriteTempPath(targetPath),
    targetPath,
    serializeGpuPreferenceMarker(entries)
  )
}

/** Sets this profile's entry and keeps every other profile's. */
export function writeGpuPreferenceMarker(
  userDataPath: string,
  preference: GpuPreference,
  profileId: string
): void {
  try {
    const entries = readGpuPreferenceMarkerEntriesForUpdate(userDataPath)
    if (entries.get(profileId) === preference) {
      return
    }
    entries.set(profileId, preference)
    writeGpuPreferenceMarkerEntries(userDataPath, entries)
  } catch (error) {
    // Best effort: a missing entry only means the next launch uses the OS default GPU.
    console.warn('[gpu-preference] Could not write the startup marker:', error)
  }
}

/** Recovery discards this profile's cached choice; without an entry it launches with the OS default. */
export function invalidateGpuPreferenceMarker(userDataPath: string, profileId: string): void {
  // An unreadable marker must fail recovery, not keep a stale entry.
  const entries = readGpuPreferenceMarkerEntriesForUpdate(userDataPath)
  if (!entries.delete(profileId)) {
    return
  }
  if (entries.size > 0) {
    writeGpuPreferenceMarkerEntries(userDataPath, entries)
    return
  }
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
      : (readGpuPreferenceMarkerEntries(userDataPath).get(activeProfileId) ??
        DEFAULT_GPU_PREFERENCE)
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
