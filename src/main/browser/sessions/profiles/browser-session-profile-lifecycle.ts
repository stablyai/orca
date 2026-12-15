import { session } from 'electron'
import { randomUUID } from 'node:crypto'
import { getOrcaProfileBrowserSessionPartition } from '../../../../shared/orca-profiles/orca-profiles'
import type {
  BrowserSessionProfile,
  BrowserSessionProfileScope
} from '../../../../shared/browser/workspaces/browser-workspace-types'
import { installBrowserSessionPartitionPolicies } from '../partition-policies/browser-session-partition-policies'
import {
  forgetBrowserSessionProfileMeta,
  type BrowserSessionMeta
} from './browser-session-meta-store'
import { invalidateCookieImportPartitionGeneration } from '../../cookies/refresh/browser-cookie-import-record'
import type { BrowserSessionLazyInitializer } from './browser-session-lazy-init'
import type { BrowserSessionProfileMap } from './browser-session-profile-map'

export type BrowserSessionProfileLifecycleContext = {
  profiles: BrowserSessionProfileMap
  lazyInit: BrowserSessionLazyInitializer
  loadPersistedMeta: () => BrowserSessionMeta
  persistMeta: (updates: Partial<BrowserSessionMeta>) => void
  persistProfiles: () => void
  clearPendingCookieImport: (partition: string) => Promise<void>
  onProfilesChanged: () => void
  defaultPartition: string
  activeOrcaProfileId: string
}

export async function createBrowserSessionProfile(
  ctx: BrowserSessionProfileLifecycleContext,
  scope: BrowserSessionProfileScope,
  label: string,
  owner?: BrowserSessionProfile['owner']
): Promise<BrowserSessionProfile | null> {
  // IPC callers can pass values outside the TypeScript scope union.
  if (scope !== 'isolated' && scope !== 'imported') {
    return null
  }
  const id = randomUUID()
  const partition = getOrcaProfileBrowserSessionPartition(ctx.activeOrcaProfileId, id)
  const profile: BrowserSessionProfile = { id, scope, partition, label, source: null, owner }
  try {
    await installBrowserSessionPartitionPolicies(profile)
  } catch (error) {
    const retirement = await import('./browser-session-profile-retirement')
    await retirement.retireFailedBrowserSessionProfile(partition, session.fromPartition(partition))
    throw error
  }
  ctx.profiles.set(profile.id, profile)
  ctx.lazyInit.markCreated(profile.partition, session.fromPartition(profile.partition))
  ctx.persistProfiles()
  void import('../../cookies/session-restore/browser-session-cookie-restore')
    .then(({ trackBrowserSessionCookies }) => trackBrowserSessionCookies(profile))
    .catch(() => {})
  ctx.onProfilesChanged()
  return profile
}

export function updateBrowserSessionProfileSource(
  ctx: BrowserSessionProfileLifecycleContext,
  profileId: string,
  source: BrowserSessionProfile['source']
): BrowserSessionProfile | null {
  const profile = ctx.profiles.get(profileId)
  if (!profile) {
    return null
  }
  const updated = { ...profile, source }
  ctx.profiles.set(profileId, updated)
  if (profileId === 'default') {
    ctx.persistMeta({ defaultSource: source })
  } else {
    ctx.persistProfiles()
  }
  ctx.onProfilesChanged()
  return updated
}

export async function deleteBrowserSessionProfile(
  ctx: BrowserSessionProfileLifecycleContext,
  profileId: string,
  onProfileDeleted: () => Promise<void> | undefined
): Promise<boolean> {
  const profile = ctx.profiles.get(profileId)
  if (
    !profile ||
    profile.scope === 'default' ||
    !(await import('./browser-profile-owned-stores')).forgetBrowserProfileOwnedStores(profile.id)
  ) {
    return false
  }
  ctx.profiles.delete(profileId)
  invalidateCookieImportPartitionGeneration(profile.partition)
  const pendingCookieRestore = ctx.lazyInit.forget(profile.partition)
  ctx.persistProfiles()
  ctx.onProfilesChanged()
  // Fence the local Session immediately on removal before any async staged-file or route teardown.
  const retirement = await import('./browser-session-profile-retirement')
  const fenced = retirement.fenceDeletedBrowserSessionProfileSync(profile)
  let stagedCleared = true
  try {
    await ctx.clearPendingCookieImport(profile.partition)
  } catch (error) {
    stagedCleared = false
    console.warn(
      '[browser-session] Failed to clear staged cookie import for deleted profile',
      error
    )
  }
  ctx.persistMeta(
    forgetBrowserSessionProfileMeta(ctx.loadPersistedMeta(), profile, ctx.defaultPartition, {
      keepPendingImport: !stagedCleared
    })
  )
  await retirement.retireDeletedBrowserSessionProfile(
    profile,
    onProfileDeleted,
    pendingCookieRestore,
    fenced
  )
  return true
}

export async function clearBrowserProfileCookies(
  ctx: BrowserSessionProfileLifecycleContext,
  profileId: string
): Promise<boolean> {
  const profile = ctx.profiles.get(profileId)
  if (!profile) {
    return false
  }
  try {
    await ctx.lazyInit.ensureInitialized(profile.partition, {
      readiness: 'cookies',
      allowUnreadSnapshot: true
    })
    if (ctx.profiles.get(profileId)?.partition !== profile.partition) {
      return false
    }
    const { clearBrowserProfileCookieJar } =
      await import('../../cookies/session-restore/browser-session-cookie-clear')
    await clearBrowserProfileCookieJar(session.fromPartition(profile.partition), profile)
    ctx.lazyInit.markCookiesCleared(profile.partition)

    // Remove staged DB/WAL/SHM files before discarding metadata; surface failure if cleanup throws.
    await ctx.clearPendingCookieImport(profile.partition)

    const current = ctx.profiles.get(profileId)
    if (current && current.partition === profile.partition) {
      ctx.profiles.set(profileId, { ...current, source: null })
      ctx.persistMeta(
        profileId === 'default'
          ? { defaultSource: null }
          : { profiles: [...ctx.profiles.values()].filter((p) => p.id !== 'default') }
      )
      ctx.onProfilesChanged()
    }
    return true
  } catch {
    return false
  }
}
