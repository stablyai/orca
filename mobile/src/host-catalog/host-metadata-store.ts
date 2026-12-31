import AsyncStorage from '@react-native-async-storage/async-storage'
import { StoredHostProfileSchema, type HostProfile, type StoredHostProfile } from './host-profile'
import { classifyLegacyHostName } from './host-name-identity'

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
export async function withoutOtherSignInsWithAuthority<T extends Origin>(
  hosts: T[]
): Promise<{ hosts: T[]; authoritative: boolean }> {
  if (!hosts.some((host) => host.openedBy)) {
    return { hosts, authoritative: true }
  }
  const { phoneAccount } = await import('../account/phone-account')
  const loaded = await phoneAccount.load()
  const current = phoneAccount.signInKey()
  return {
    hosts: hosts.filter((host) => !isLeftover(host, hosts, current)),
    authoritative: loaded && current !== undefined
  }
}

export async function withoutOtherSignIns<T extends Origin>(hosts: T[]): Promise<T[]> {
  return (await withoutOtherSignInsWithAuthority(hosts)).hosts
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

type ParsedStoredHostProfiles = {
  hosts: StoredHostProfile[]
  complete: boolean
}

export function parseStoredHostProfilesWithCompleteness(
  raw: string | null
): ParsedStoredHostProfiles | null {
  if (!raw) {
    return { hosts: [], complete: true }
  }
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) {
      return null
    }
    let complete = true
    const hosts = parsed.flatMap((item) => {
      // Why: pre-v0.0.3 records embedded secrets; users re-pair instead of migrating them.
      if (item && typeof item === 'object' && 'deviceToken' in item) {
        complete = false
        return []
      }
      const result = StoredHostProfileSchema.safeParse(item)
      if (!result.success) {
        complete = false
        return []
      }
      return [classifyLegacyHostName(result.data)]
    })
    return { hosts, complete }
  } catch {
    return null
  }
}

export function parseStoredHostProfiles(raw: string | null): StoredHostProfile[] | null {
  return parseStoredHostProfilesWithCompleteness(raw)?.hosts ?? null
}
