import AsyncStorage from '@react-native-async-storage/async-storage'
import { StoredHostProfileSchema, type HostProfile, type StoredHostProfile } from './host-profile'
import { classifyLegacyHostName } from './host-name-identity'
import { isHostCatalogObserver } from './host-action'

export const STORED_HOST_PROFILES_STORAGE_KEY = 'orca:hosts'

export async function loadStoredHostProfiles(): Promise<StoredHostProfile[] | null> {
  return parseStoredHostProfiles(await AsyncStorage.getItem(STORED_HOST_PROFILES_STORAGE_KEY))
}

/** What another sign-in brought counts as not there, whether or not it is still stored. */
export async function withoutOtherSignIns<T extends Pick<HostProfile, 'openedBy'>>(
  hosts: T[]
): Promise<T[]> {
  if (!hosts.some((host) => host.openedBy)) {
    return hosts
  }
  const { phoneAccount, storedSignInKey } = await import('../account/phone-account')
  const observer = isHostCatalogObserver()
  if (!observer) {
    await phoneAccount.load()
  }
  const current = observer ? await storedSignInKey() : phoneAccount.signInKey()
  return hosts.filter((host) => !host.openedBy || host.openedBy === current)
}

export async function readStoredHostProfilesForMutation(): Promise<StoredHostProfile[]> {
  try {
    const parsed = await loadStoredHostProfiles()
    if (parsed) {
      return parsed
    }
  } catch {
    // Normalize storage and payload failures for fail-closed mutations.
  }
  throw new Error('host list storage unreadable')
}

export function writeStoredHostProfiles(hosts: readonly StoredHostProfile[]): Promise<void> {
  return AsyncStorage.setItem(STORED_HOST_PROFILES_STORAGE_KEY, JSON.stringify(hosts))
}

export function toStoredHostProfile(host: HostProfile): StoredHostProfile {
  const {
    id,
    name,
    personalName,
    lastKnownMachineName,
    lastKnownHostPlatform,
    lastKnownHostMachine,
    lastKnownInstallationId,
    endpoint,
    publicKeyB64,
    lastConnected,
    openedBy
  } = host
  return {
    id,
    name,
    ...(personalName !== undefined ? { personalName } : {}),
    ...(lastKnownMachineName !== undefined ? { lastKnownMachineName } : {}),
    ...(lastKnownHostPlatform !== undefined ? { lastKnownHostPlatform } : {}),
    ...(lastKnownHostMachine !== undefined ? { lastKnownHostMachine } : {}),
    ...(lastKnownInstallationId !== undefined ? { lastKnownInstallationId } : {}),
    endpoint,
    publicKeyB64,
    lastConnected,
    ...(openedBy !== undefined ? { openedBy } : {})
  }
}

export function parseStoredHostProfiles(raw: string | null): StoredHostProfile[] | null {
  if (!raw) {
    return []
  }
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) {
      return null
    }
    return parsed.flatMap((item) => {
      // Why: pre-v0.0.3 records embedded secrets; users re-pair instead of migrating them.
      if (item && typeof item === 'object' && 'deviceToken' in item) {
        return []
      }
      const result = StoredHostProfileSchema.safeParse(item)
      return result.success ? [classifyLegacyHostName(result.data)] : []
    })
  } catch {
    return null
  }
}
