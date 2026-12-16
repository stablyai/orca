import { getOrcaProfileBrowserSessionPartition } from '../../../../shared/orca-profiles/orca-profiles'
import type { BrowserSessionProfile } from '../../../../shared/browser/workspaces/browser-workspace-types'

const BROWSER_SESSION_PROFILE_ID_RE =
  /^[\da-f-]{8}-[\da-f-]{4}-[\da-f-]{4}-[\da-f-]{4}-[\da-f-]{12}$/

// Persisted metadata must not add arbitrary partitions to the webview allowlist.
export function isValidPersistedBrowserSessionProfile(
  profile: unknown,
  activeOrcaProfileId: string
): profile is BrowserSessionProfile {
  if (!profile || typeof profile !== 'object') {
    return false
  }
  const candidate = profile as Partial<BrowserSessionProfile>
  return (
    candidate.id !== 'default' &&
    candidate.scope !== 'default' &&
    typeof candidate.id === 'string' &&
    typeof candidate.partition === 'string' &&
    typeof candidate.label === 'string' &&
    isProfileOwnedSessionPartition(candidate.id, candidate.partition, activeOrcaProfileId)
  )
}

function isProfileOwnedSessionPartition(
  profileId: string,
  partition: string,
  activeOrcaProfileId: string
): boolean {
  return (
    BROWSER_SESSION_PROFILE_ID_RE.test(profileId) &&
    partition === getOrcaProfileBrowserSessionPartition(activeOrcaProfileId, profileId)
  )
}

export function assertCookieCopyProfiles(
  persisted: BrowserSessionProfile[],
  current: BrowserSessionProfile[],
  activeOrcaProfileId: string
): void {
  const ids = new Set(persisted.map((profile) => profile?.id))
  if (
    !persisted.every(
      (profile) =>
        isValidPersistedBrowserSessionProfile(profile, activeOrcaProfileId) &&
        (profile.scope === 'isolated' || profile.scope === 'imported')
    ) ||
    ids.size !== persisted.length ||
    current.some((profile) => profile.id !== 'default' && !ids.has(profile.id))
  ) {
    throw new Error('browser_session_profiles_invalid')
  }
}
