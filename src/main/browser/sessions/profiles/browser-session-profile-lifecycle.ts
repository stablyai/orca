import { session } from 'electron'
import { randomUUID } from 'node:crypto'
import { isManagedBrowserProfileOf } from '../../../../shared/browser/profiles/browser-profile-scope'
import { getOrcaProfileBrowserSessionPartition } from '../../../../shared/orca-profiles/orca-profiles'
import type {
  BrowserSessionProfile,
  BrowserSessionProfileScope
} from '../../../../shared/browser/workspaces/browser-workspace-types'
import { installBrowserSessionPartitionPolicies } from '../partition-policies/browser-session-partition-policies'
import {
  forgetBrowserSessionProfileMeta,
  forgetPendingBrowserCookieImport,
  type BrowserSessionMeta,
  type BrowserSessionMetaUpdate
} from './browser-session-meta-store'
import type { BrowserSessionLazyInitializer } from './browser-session-lazy-init'
import type { BrowserSessionProfileMap } from './browser-session-profile-map'

export type BrowserSessionProfileLifecycleContext = {
  profiles: BrowserSessionProfileMap
  lazyInit: BrowserSessionLazyInitializer
  hydrateProfiles: () => void
  persistMeta: (updates: BrowserSessionMetaUpdate) => void
  getDefaultProfileId: () => string | null
  setDefaultProfileId: (profileId: string | null) => void
  defaultPartition: string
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
  if (owner) {
    for (const existing of ctx.profiles.values()) {
      if (isManagedBrowserProfileOf(existing, owner)) {
        return existing
      }
    }
  }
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

export function setDefaultBrowserSessionProfile(
  ctx: BrowserSessionProfileLifecycleContext,
  profileId: string | null
): BrowserSessionProfile | null {
  const normalized = !profileId || profileId === 'default' ? null : profileId
  ctx.hydrateProfiles()
  const target =
    normalized === null
      ? (ctx.profiles.get('default') ?? null)
      : (ctx.profiles.get(normalized) ?? null)
  if (!target) {
    return null
  }
  if (ctx.getDefaultProfileId() === normalized) {
    return target
  }
  try {
    ctx.persistMeta((current) => {
      if (normalized !== null && !current.profiles.some((entry) => entry?.id === normalized)) {
        throw new Error('browser_profile_deleted')
      }
      return { defaultProfileId: normalized }
    })
  } catch (error) {
    if (error instanceof Error && error.message === 'browser_profile_deleted') {
      return null
    }
    throw error
  }
  ctx.setDefaultProfileId(normalized)
  ctx.onProfilesChanged()
  return target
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
  profile: BrowserSessionProfile,
  clearPendingImport = false
): void {
  ctx.persistMeta((meta) => {
    const { profiles } = meta
    const pending = clearPendingImport
      ? forgetPendingBrowserCookieImport(meta, profile.partition, ctx.defaultPartition)
      : {}
    if (profile.id === 'default') {
      return { ...pending, defaultSource: profile.source }
    }
    const index = profiles.findIndex(
      (entry) => entry?.id === profile.id && entry.partition === profile.partition
    )
    if (index === -1) {
      throw new Error('browser_profile_deleted')
    }
    profiles[index] = { ...profiles[index], source: profile.source }
    return { ...pending, profiles }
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
    return forgetBrowserSessionProfileMeta(current, profile, ctx.defaultPartition)
  })
  if (!stores.forgetBrowserProfileOwnedStores(profileId)) {
    // Restore the complete profile and extension settings for a deletion retry.
    ctx.persistMeta(meta)
    return false
  }
  if (ctx.getDefaultProfileId() === profileId) {
    ctx.setDefaultProfileId(null)
  }
  ctx.profiles.delete(profileId)
  const pendingCookieRestore = ctx.lazyInit.forget(profile.partition)
  const fenced = retirement.fenceDeletedBrowserSessionProfileSync(profile)
  ctx.onProfilesChanged()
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
  const releaseClear = ctx.lazyInit.beginCookieClear(profile.partition)
  if (!releaseClear) {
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
    await ctx.clearPendingCookieImport(profile.partition)
    if (ctx.profiles.get(profileId)?.partition !== profile.partition) {
      return false
    }
    await clearBrowserProfileCookieJar(session.fromPartition(profile.partition), profile)
    ctx.lazyInit.markCookiesCleared(profile.partition)
    const current = ctx.profiles.get(profileId)
    if (current?.partition === profile.partition) {
      persistProfileSource(ctx, { ...current, source: null }, true)
      ctx.onProfilesChanged()
    }
    return true
  } catch {
    return false
  } finally {
    releaseClear()
  }
}

export async function clearProfilePendingCookieImport(
  metadataPath: string,
  defaultPartition: string,
  partition: string
): Promise<void> {
  const staging = await import('../../cookies/staging/browser-session-cookie-staging')
  await staging.clearPendingBrowserCookieImport({ metadataPath, defaultPartition, partition })
}
