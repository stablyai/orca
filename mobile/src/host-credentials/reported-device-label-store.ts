import AsyncStorage from '@react-native-async-storage/async-storage'
import { Platform } from 'react-native'

const REPORTED_LABEL_PREFIX = 'orca.reported-device-label.'
const reportedLabelCache = new Map<string, string | null>()
let cacheVersion = 0

function storageKey(hostId: string): string {
  return `${REPORTED_LABEL_PREFIX}${hostId}`
}

function encodeEntry(deviceId: string, label: string): string {
  return JSON.stringify([deviceId, label])
}

export async function hasReportedDeviceLabel(
  hostId: string,
  deviceId: string,
  label: string
): Promise<boolean> {
  if (Platform.OS === 'web') {
    return false
  }
  const expected = encodeEntry(deviceId, label)
  if (reportedLabelCache.has(hostId)) {
    return reportedLabelCache.get(hostId) === expected
  }
  const version = cacheVersion
  try {
    const stored = await AsyncStorage.getItem(storageKey(hostId))
    if (version === cacheVersion) {
      reportedLabelCache.set(hostId, stored)
    }
    return stored === expected
  } catch {
    return false
  }
}

export async function recordReportedDeviceLabel(
  hostId: string,
  deviceId: string,
  label: string
): Promise<void> {
  if (Platform.OS === 'web') {
    return
  }
  const encoded = encodeEntry(deviceId, label)
  cacheVersion++
  reportedLabelCache.set(hostId, encoded)
  try {
    await AsyncStorage.setItem(storageKey(hostId), encoded)
  } catch {
    // Best-effort cache; worst case next app launch re-checks once.
  }
}

export async function deleteReportedDeviceLabel(hostId: string): Promise<void> {
  cacheVersion++
  reportedLabelCache.delete(hostId)
  if (Platform.OS === 'web') {
    return
  }
  try {
    await AsyncStorage.removeItem(storageKey(hostId))
  } catch {
    // Ignore cleanup failures.
  }
}

export function evictReportedDeviceLabelCache(hostId?: string): void {
  cacheVersion++
  if (hostId === undefined) {
    reportedLabelCache.clear()
  } else {
    reportedLabelCache.delete(hostId)
  }
}
