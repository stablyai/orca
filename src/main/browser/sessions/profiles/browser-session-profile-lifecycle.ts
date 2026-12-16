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
  type BrowserSessionMeta,
  type BrowserSessionMetaUpdate
} from './browser-session-meta-store'
import {
  beginCookiePartitionClear,
  deleteCookieImportRecord
} from '../../cookies/refresh/browser-cookie-import-record'
import type { BrowserSessionLazyInitializer } from './browser-session-lazy-init'
import type { BrowserSessionProfileMap } from './browser-session-profile-map'

export type BrowserSessionProfileLifecycleContext = {
  profiles: BrowserSessionProfileMap
  lazyInit: BrowserSessionLazyInitializer
  hydrateProfiles: () => void
  persistMeta: (updates: BrowserSessionMetaUpdate) => void
  consumePendingCookieImport: (partition: string) => Promise<void>
  clearPendingCookieImport: (partition: string) => Promise<void>
  onProfilesChanged: () => void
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
  ctx.hydrateProfiles()
  const id = randomUUID()
  const partition = getOrcaProfileBrowserSessionPartition(ctx.activeOrcaProfileId, id)
  const profile: BrowserSessionProfile = { id, scope, partition, label, source: null, owner }
  try {
    await installBrowserSessionPartitionPolicies(profile)
    const { trackBrowserSessionCookies } =
      await import('../../cookies/session-restore/browser-session-cookie-restore')
    trackBrowserSessionCookies(profile)
    ctx.persistMeta(({ profiles }) => ({ profiles: [...profiles, profile] }))
  } catch (error) {
    const retirement = await import('./browser-session-profile-retirement')
    await retirement.retireFailedBrowserSessionProfile(partition, session.fromPartition(partition))
    throw error
  }
  ctx.profiles.set(profile.id, profile)
  ctx.lazyInit.markCreated(profile.partition, session.fromPartition(profile.partition))
  ctx.onProfilesChanged()
  return profile
}

export function updateBrowserSessionProfileSource(
  ctx: BrowserSessionProfileLifecycleContext,
  profileId: string,
  source: BrowserSessionProfile['source']
): BrowserSessionProfile | null {
  ctx.hydrateProfiles()
  const profile = ctx.profiles.get(profileId)
  if (!profile) {
    return null
  }
  const updated = { ...profile, source }
  persistProfileSource(ctx, updated)
  ctx.onProfilesChanged()
  return updated
}

function persistProfileSource(
  ctx: BrowserSessionProfileLifecycleContext,
  profile: BrowserSessionProfile
): void {
  ctx.persistMeta(({ profiles }) => {
    if (profile.id === 'default') {
      return { defaultSource: profile.source }
    }
    const index = profiles.findIndex(
      (entry) => entry?.id === profile.id && entry.partition === profile.partition
    )
    if (index === -1) {
      throw new Error('browser_profile_deleted')
    }
    profiles[index] = { ...profiles[index], source: profile.source }
    return { profiles }
  })
  ctx.profiles.set(profile.id, profile)
}

export async function deleteBrowserSessionProfile(
  ctx: BrowserSessionProfileLifecycleContext,
  profileId: string,
  onProfileDeleted: () => Promise<void> | undefined
): Promise<boolean> {
  ctx.hydrateProfiles()
  const profile = ctx.profiles.get(profileId)
  if (!profile || profile.scope === 'default') {
    return false
  }
  const [stores, retirement] = await Promise.all([
    import('./browser-profile-owned-stores'),
    import('./browser-session-profile-retirement')
  ])
  if (ctx.profiles.get(profileId)?.partition !== profile.partition) {
    return false
  }
  let meta!: BrowserSessionMeta
  ctx.persistMeta((current) => {
    meta = current
    return forgetBrowserSessionProfileMeta(current, profile)
  })
  if (!stores.forgetBrowserPasswordVault(profileId)) {
    // Restore the complete profile and extension settings for a deletion retry.
    ctx.persistMeta(meta)
    return false
  }
  ctx.profiles.delete(profileId)
  const pendingCookieRestore = ctx.lazyInit.forget(profile.partition)
  const fenced = retirement.fenceDeletedBrowserSessionProfileSync(profile)
  stores.forgetBrowserProfileOwnedStores(profileId)
  ctx.onProfilesChanged()
  try {
    await ctx.clearPendingCookieImport(profile.partition)
  } catch (error) {
    console.warn(
      '[browser-session] Failed to clear staged cookie import for deleted profile',
      error
    )
  }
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
  ctx.hydrateProfiles()
  const profile = ctx.profiles.get(profileId)
  if (!profile) {
    return false
  }
  // Hold a clear reservation across restore wait, live wipe, snapshot removal, staged cleanup, and badge commit.
  const releaseClear = beginCookiePartitionClear(profile.partition)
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
    await ctx.consumePendingCookieImport(profile.partition)
    try {
      await clearBrowserProfileCookieJar(session.fromPartition(profile.partition), profile)
      ctx.lazyInit.markCookiesCleared(profile.partition)
      const current = ctx.profiles.get(profileId)
      if (current && current.partition === profile.partition) {
        persistProfileSource(ctx, { ...current, source: null })
      }
      await deleteCookieImportRecord(profile.partition)
      if (ctx.profiles.get(profileId)?.partition === profile.partition) {
        ctx.onProfilesChanged()
      }
    } finally {
      // Replay is already disabled. Startup retries cleanup of the consumed entry.
      await ctx.clearPendingCookieImport(profile.partition).catch((error) => {
        console.warn('[browser-session] Deferred consumed cookie import cleanup', error)
      })
    }
    return true
  } catch {
    return false
  } finally {
    releaseClear()
  }
}
