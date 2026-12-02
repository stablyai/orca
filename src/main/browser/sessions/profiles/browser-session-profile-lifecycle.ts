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
import type { BrowserSessionLazyInitializer } from './browser-session-lazy-init'
import type { BrowserSessionProfileMap } from './browser-session-profile-map'

export type BrowserSessionProfileLifecycleContext = {
  profiles: BrowserSessionProfileMap
  lazyInit: BrowserSessionLazyInitializer
  loadPersistedMeta: () => BrowserSessionMeta
  persistMeta: (updates: Partial<BrowserSessionMeta>) => void
  persistProfiles: () => void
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
  ctx.lazyInit.markCreated(profile.partition)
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
  const pendingCookieRestore = ctx.lazyInit.forget(profile.partition)
  ctx.persistProfiles()
  ctx.onProfilesChanged()
  ctx.persistMeta(
    forgetBrowserSessionProfileMeta(ctx.loadPersistedMeta(), profile, ctx.defaultPartition)
  )
  const retirement = await import('./browser-session-profile-retirement')
  await retirement.retireDeletedBrowserSessionProfile(
    profile,
    onProfileDeleted,
    pendingCookieRestore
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
    await ctx.lazyInit.ensureInitialized(profile.partition)
    // The clear shares the profile jar's import admission, so a refresh cannot badge it after this.
    const { clearBrowserProfileCookieJarWithSource } =
      await import('../../cookies/session-restore/browser-session-cookie-clear')
    return await clearBrowserProfileCookieJarWithSource(profile, async () => {
      const current = ctx.profiles.get(profileId)
      if (current?.partition !== profile.partition) {
        return false
      }
      // Clear import metadata first so quitting during storage cleanup cannot leave a stale source badge.
      ctx.profiles.set(profileId, { ...current, source: null })
      const meta = ctx.loadPersistedMeta()
      const pendingCookieImports = { ...meta.pendingCookieImports }
      delete pendingCookieImports[profile.partition]
      ctx.persistMeta({
        ...(profileId === 'default'
          ? { defaultSource: null, pendingCookieDbPath: null }
          : { profiles: [...ctx.profiles.values()].filter((p) => p.id !== 'default') }),
        pendingCookieImports
      })
      ctx.onProfilesChanged()
      return true
    })
  } catch {
    return false
  }
}
