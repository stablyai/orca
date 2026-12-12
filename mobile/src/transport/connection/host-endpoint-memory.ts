import AsyncStorage from '@react-native-async-storage/async-storage'
import { readLocalNetworkFingerprint } from './host-path-memory'

type HostEndpointRecord = { endpoint: string; fingerprint: string }

const STORAGE_KEY_PREFIX = 'orca:host-endpoint:v1:'

/** The endpoint that last answered on this Wi-Fi, so a cold start can try it before the rest. */
export async function lastGoodHostEndpointHere(
  hostId: string,
  endpoints: readonly string[]
): Promise<string | null> {
  try {
    const [stored, fingerprint] = await Promise.all([
      AsyncStorage.getItem(storageKey(hostId)),
      readLocalNetworkFingerprint()
    ])
    const record = parseRecord(stored)
    return record?.fingerprint === fingerprint && endpoints.includes(record.endpoint)
      ? record.endpoint
      : null
  } catch {
    return null
  }
}

export async function recordHostGoodEndpoint(hostId: string, endpoint: string): Promise<void> {
  try {
    const fingerprint = await readLocalNetworkFingerprint()
    if (!fingerprint) {
      return
    }
    const record: HostEndpointRecord = { endpoint, fingerprint }
    await AsyncStorage.setItem(storageKey(hostId), JSON.stringify(record))
  } catch {
    // A lost record only costs the next cold start a failed probe on a dead route.
  }
}

function parseRecord(stored: string | null): HostEndpointRecord | null {
  if (!stored) {
    return null
  }
  try {
    const value: unknown = JSON.parse(stored)
    if (typeof value !== 'object' || value === null) {
      return null
    }
    if (!('endpoint' in value) || !('fingerprint' in value)) {
      return null
    }
    return typeof value.endpoint === 'string' && typeof value.fingerprint === 'string'
      ? { endpoint: value.endpoint, fingerprint: value.fingerprint }
      : null
  } catch {
    return null
  }
}

function storageKey(hostId: string): string {
  return `${STORAGE_KEY_PREFIX}${hostId}`
}
