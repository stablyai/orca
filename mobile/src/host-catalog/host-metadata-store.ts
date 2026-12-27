import AsyncStorage from '@react-native-async-storage/async-storage'
import { StoredHostProfileSchema, type HostProfile, type StoredHostProfile } from './host-profile'
import { classifyLegacyHostName } from './host-name-identity'
import { isHostCatalogObserver } from './host-action'

export const STORED_HOST_PROFILES_STORAGE_KEY = 'orca:hosts'

export async function loadStoredHostProfiles(): Promise<StoredHostProfile[] | null> {
  return parseStoredHostProfiles(await AsyncStorage.getItem(STORED_HOST_PROFILES_STORAGE_KEY))
}

type Origin = Pick<HostProfile, 'openedBy' | 'publicKeyB64'>

/** Whether what a sign-in brought is over: that sign-in ended, or the computer was paired by code since. */
export function isLeftover(
  { openedBy, publicKeyB64 }: Origin,
  hosts: readonly Origin[],
  signInKey: string | null | undefined
): boolean {
  return (
    openedBy !== undefined &&
    (openedBy !== signInKey ||
      hosts.some((host) => !host.openedBy && host.publicKeyB64 === publicKeyB64))
  )
}

/** Leftovers count as not there, whether or not they are still stored. */
export async function withoutOtherSignIns<T extends Origin>(hosts: T[]): Promise<T[]> {
  if (!hosts.some((host) => host.openedBy)) {
    return hosts
  }
  const account = await import('../account/phone-account')
  const observer = isHostCatalogObserver()
  if (!observer) {
    await account.phoneAccount.load()
  }
  const current = observer
    ? (await account.storedSignIn())?.publicKeyB64
    : account.phoneAccount.signInKey()
  return hosts.filter((host) => !isLeftover(host, hosts, current))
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
