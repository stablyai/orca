import { app, session } from 'electron'
import { join } from 'node:path'
import { ORCA_BROWSER_PARTITION } from '#shared/browser/browser-session-partition'
import {
  DEFAULT_LOCAL_ORCA_PROFILE_ID,
  getOrcaProfileBrowserDefaultPartition
} from '#shared/orca-profiles/orca-profiles'
import type {
  BrowserSessionProfile,
  BrowserSessionProfileScope
} from '#shared/browser/workspaces/browser-workspace-types'
import {
  BROWSER_SESSION_META_FILE_NAME,
  getCachedBrowserExtensionIds,
  loadBrowserSessionMeta,
  persistBrowserSessionMeta,
  readBrowserSessionSnapshot,
  type BrowserExtensionIdLists,
  type BrowserSessionMeta,
  type BrowserSessionMetaUpdate
} from './browser-session-meta-store'
import { isValidPersistedBrowserSessionProfile } from './browser-session-persisted-profile-validation'
import { retryPartialCookieRestore } from './browser-session-lazy-init-state'
import { BrowserSessionProfileMap } from './browser-session-profile-map'
import {
  BrowserSessionLazyInitializer,
  type EnsureBrowserSessionInitOptions as InitOptions
} from './browser-session-lazy-init'
import {
  clearBrowserProfileCookies,
  clearProfilePendingCookieImport,
  createBrowserSessionProfile,
  deleteBrowserSessionProfile,
  setDefaultBrowserSessionProfile,
  updateBrowserSessionProfileSource,
  type BrowserSessionProfileLifecycleContext
} from './browser-session-profile-lifecycle'
import {
  clearBrowserRoutePartitionPolicies,
  installBrowserRoutePartitionPolicies
} from '../../routing/sessions/browser-session-route-policies'
import { trackAttachedBrowserExtensionSessionIdle } from '../../extensions/profile-sessions/browser-extension-idle-tracking'
import {
  attachBrowserExtensionsToProfileSession,
  getBrowserExtensionSessionForProfile
} from '../../extensions/profile-sessions/browser-extension-session-loader'
import {
  browserExtensionRouteSessionProfile as routeSessionProfile,
  browserExtensionSourceProfileId as sourceProfileId
} from '../../extensions/profile-sessions/browser-extension-route-profiles'
import { isBrowserExtensionSupportEnabled } from '../../extensions/browser-extension-support'

type ExtensionIdListUpdate = (byProfile: Record<string, string[]>) => Record<string, string[]>

export type BrowserSessionRegistryProfileOptions = {
  orcaProfileId: string
  profileDirectory: string
  allowUnreadKeychain?: boolean
}

// This registry supplies the partition allowlist used by will-attach-webview.

class BrowserSessionRegistry {
  private readonly profiles = new BrowserSessionProfileMap()
  private readonly lazyInit = new BrowserSessionLazyInitializer(this.profiles)
  private activeOrcaProfileId = DEFAULT_LOCAL_ORCA_PROFILE_ID
  private metadataPathOverride: string | null = null
  private defaultPartition = ORCA_BROWSER_PARTITION
  private defaultProfileId: string | null = null
  private profileGeneration = 0
  private startupHydrationAttempted = false
  private persistedProfilesComplete = false
  private recoveryInFlight: Promise<boolean> | null = null
  // Why: profiles change from IPC, the CLI and managed-profile owners; open windows and paired clients only learn of it here.
  onProfilesChanged: BrowserSessionProfileLifecycleContext['onProfilesChanged'] | null = null
  onProfileDeleted: ((profileId: string) => Promise<void>) | null = null

  constructor() {
    // At module load the active profile directory is not known yet.
    this.resetDefaultProfile(null)
  }

  configureForOrcaProfile(options: BrowserSessionRegistryProfileOptions): void {
    this.activeOrcaProfileId = options.orcaProfileId
    this.metadataPathOverride = join(options.profileDirectory, BROWSER_SESSION_META_FILE_NAME)
    this.defaultPartition = getOrcaProfileBrowserDefaultPartition(options.orcaProfileId)
    this.profiles.clear()
    this.lazyInit.reset(options.allowUnreadKeychain === true)
    this.defaultProfileId = null
    this.profileGeneration += 1
    this.startupHydrationAttempted = false
    this.persistedProfilesComplete = false
    this.recoveryInFlight = null
    this.resetDefaultProfile(null)
  }

  private resetDefaultProfile(source: BrowserSessionProfile['source']): void {
    this.profiles.set('default', {
      id: 'default',
      scope: 'default',
      partition: this.defaultPartition,
      label: 'Default',
      source
    })
  }

  private get metadataPath(): string {
    return (
      this.metadataPathOverride ?? join(app.getPath('userData'), BROWSER_SESSION_META_FILE_NAME)
    )
  }

  private persistMeta(updates: BrowserSessionMetaUpdate, strict = false): void {
    persistBrowserSessionMeta(() => this.metadataPath, this.defaultPartition, updates, { strict })
  }

  private loadPersistedMeta(strict = false): BrowserSessionMeta {
    return loadBrowserSessionMeta(() => this.metadataPath, this.defaultPartition, { strict })
  }

  // Restore persisted profile metadata without eagerly materializing Chromium StoragePartitions.
  async initializeBrowserSessionsFromPersistedState(): Promise<boolean> {
    const { metadataPath, defaultPartition, activeOrcaProfileId } = this
    const snapshot = await readBrowserSessionSnapshot(metadataPath, defaultPartition, 'startup')
    const { meta, profilesRead } = snapshot
    // Replay cookies before Chromium opens the live DB via session.fromPartition.
    if (Object.keys(meta.pendingCookieImports).length > 0) {
      const staging = await import('../../cookies/staging/browser-session-cookie-staging')
      await staging
        .applyPendingBrowserCookieImports({
          metadataPath,
          defaultPartition,
          activeOrcaProfileId,
          snapshot
        })
        .catch((error: unknown) =>
          console.warn('[browser-session] Pending cookie replay failed:', error)
        )
    }
    if (meta.defaultSource && this.getDefaultProfile().source === null) {
      this.resetDefaultProfile(meta.defaultSource)
    }
    const hydrated = this.hydrateFromPersisted(meta.profiles)
    if (this.defaultProfileId === null) {
      this.syncDefaultProfileId(meta.defaultProfileId)
    }

    // Defer default profile partition creation until a restored tab or first browser action needs it.
    this.lazyInit.deferIfUnmaterialized(this.getDefaultProfile().partition)
    this.profiles.invalidateSessionIndex()
    this.startupHydrationAttempted = true
    this.persistedProfilesComplete = hydrated && (profilesRead || snapshot.fileMissing === true)
    return hydrated && profilesRead
  }

  isPartitionDeferred(partition: string): boolean {
    return this.lazyInit.isDeferred(partition)
  }

  needsSessionInitialization(partition: string): boolean {
    return this.lazyInit.needsInitialization(partition)
  }

  pendingCookieClear = (partition: string): Promise<void> | undefined =>
    this.lazyInit.pendingCookieClear(partition)

  beginCookieClear(partition: string): (() => void) | null {
    return this.lazyInit.beginCookieClear(partition)
  }

  ensureSessionInitialized(partition: string, options?: InitOptions): Promise<void> {
    const ready = this.lazyInit.ensureInitialized(partition, options)
    return retryPartialCookieRestore(this.lazyInit, partition, ready, options)
  }

  whenSessionInitializing(partition: string): Promise<void> | null {
    const pending = this.lazyInit.whenInitializing(partition)
    return pending && retryPartialCookieRestore(this.lazyInit, partition, pending)
  }

  /** Extensions start on demand for local profiles, including those used by routed pages. */
  attachExtensions(profileId: string): Promise<boolean> {
    const ready = this.attachProfileExtensions(profileId)
    // Background reattaches have no waiter. Page readiness still needs the original rejection.
    void ready.catch((error) => console.warn('[browser-session] Extension attach failed:', error))
    return ready
  }

  private async attachProfileExtensions(profileId: string): Promise<boolean> {
    const localProfile = this.profiles.get(profileId)
    const profile = localProfile ?? routeSessionProfile(profileId)
    if (!profile || !isBrowserExtensionSupportEnabled()) {
      return false
    }
    if (localProfile && this.needsSessionInitialization(profile.partition)) {
      await this.ensureSessionInitialized(profile.partition)
      if (
        this.getProfile(profileId)?.partition !== profile.partition ||
        !isBrowserExtensionSupportEnabled()
      ) {
        return false
      }
    }
    if (getBrowserExtensionSessionForProfile(profileId)) {
      return true
    }
    const enabled = this.getEnabledExtensionIds(profileId)
    const sess = attachBrowserExtensionsToProfileSession(profile, enabled)
    if (sess) {
      const reattach = () => this.attachExtensions(profileId)
      trackAttachedBrowserExtensionSessionIdle(profileId, sess, reattach)
    }
    return !!sess
  }

  /** A remote page's session uses its local profile's list. */
  private extensionIds(pageProfileId: string, list: keyof BrowserExtensionIdLists): string[] {
    const profileId = sourceProfileId(pageProfileId)
    const cached = getCachedBrowserExtensionIds(this.metadataPath, profileId, list)
    return cached ?? this.loadPersistedMeta()[list][profileId] ?? []
  }

  getEnabledExtensionIds(pageProfileId: string): string[] {
    return this.extensionIds(pageProfileId, 'enabledExtensionIdsByProfileId')
  }

  updateEnabledExtensionIds(update: ExtensionIdListUpdate): void {
    this.persistMeta((meta) => ({
      enabledExtensionIdsByProfileId: update(meta.enabledExtensionIdsByProfileId)
    }))
  }

  getPinnedExtensionIds(pageProfileId: string): string[] {
    return this.extensionIds(pageProfileId, 'pinnedExtensionIdsByProfileId')
  }

  updatePinnedExtensionIds(update: ExtensionIdListUpdate): void {
    this.persistMeta((meta) => ({
      pinnedExtensionIdsByProfileId: update(meta.pinnedExtensionIdsByProfileId)
    }))
  }

  private syncDefaultProfileId(candidate: string | null): void {
    this.defaultProfileId =
      candidate && candidate !== 'default' && this.profiles.has(candidate) ? candidate : null
  }

  private lifecycleContext(): BrowserSessionProfileLifecycleContext {
    return {
      profiles: this.profiles,
      lazyInit: this.lazyInit,
      hydrateProfiles: () => {
        const meta = this.loadPersistedMeta(true)
        this.resetDefaultProfile(meta.defaultSource)
        const hydrated = this.hydrateFromPersisted(meta.profiles)
        this.syncDefaultProfileId(meta.defaultProfileId)
        this.profiles.invalidateSessionIndex()
        this.persistedProfilesComplete = hydrated
      },
      persistMeta: (updates) => this.persistMeta(updates, true),
      getDefaultProfileId: () => this.getDefaultProfileId(),
      setDefaultProfileId: (profileId) => this.syncDefaultProfileId(profileId),
      clearPendingCookieImport: (partition) => this.clearPendingCookieImport(partition),
      onProfilesChanged: (change) => this.onProfilesChanged?.(change),
      defaultPartition: this.defaultPartition,
      activeOrcaProfileId: this.activeOrcaProfileId
    }
  }

  clearPendingCookieImport = (partition: string): Promise<void> =>
    clearProfilePendingCookieImport(this.metadataPath, this.defaultPartition, partition)

  getDefaultProfile = (): BrowserSessionProfile => this.profiles.get('default')!
  getDefaultProfileId = (): string | null =>
    this.defaultProfileId && this.profiles.has(this.defaultProfileId) ? this.defaultProfileId : null
  getDefaultNewTabProfile = (): BrowserSessionProfile =>
    (this.defaultProfileId && this.profiles.get(this.defaultProfileId)) || this.getDefaultProfile()
  setDefaultProfile = (profileId: string | null): BrowserSessionProfile | null =>
    setDefaultBrowserSessionProfile(this.lifecycleContext(), profileId)
  getProfile = (profileId: string): BrowserSessionProfile | null =>
    this.profiles.get(profileId) ?? null
  listProfiles = (): BrowserSessionProfile[] => [...this.profiles.values()]

  /** Re-reads persisted metadata asynchronously once disk becomes readable after a failed startup read. */
  retryHydrateIfIncomplete(): Promise<boolean> {
    if (!this.startupHydrationAttempted || this.persistedProfilesComplete) {
      return Promise.resolve(false)
    }
    if (this.recoveryInFlight) {
      return this.recoveryInFlight
    }
    const generation = this.profileGeneration
    const { metadataPath, defaultPartition, activeOrcaProfileId } = this
    const recovery = (async (): Promise<boolean> => {
      const snapshot = await readBrowserSessionSnapshot(metadataPath, defaultPartition, 'startup')
      if (generation !== this.profileGeneration || this.persistedProfilesComplete) {
        return false
      }
      const { meta, profilesRead, fileMissing } = snapshot
      if (!profilesRead && !fileMissing) {
        return false
      }
      // Only replay staged imports into partitions Chromium has not opened yet; live partitions stay pending until next startup.
      const deferredPendingCookieImports = Object.fromEntries(
        Object.entries(meta.pendingCookieImports).filter(
          ([partition]) =>
            this.profiles.idForPartition(partition) === null || this.lazyInit.isDeferred(partition)
        )
      )
      if (Object.keys(deferredPendingCookieImports).length > 0) {
        const staging = await import('../../cookies/staging/browser-session-cookie-staging')
        await staging
          .applyPendingBrowserCookieImports({
            metadataPath,
            defaultPartition,
            activeOrcaProfileId,
            snapshot: {
              ...snapshot,
              meta: { ...meta, pendingCookieImports: deferredPendingCookieImports }
            }
          })
          .catch((error: unknown) =>
            console.warn('[browser-session] Pending cookie replay failed:', error)
          )
        if (generation !== this.profileGeneration || this.persistedProfilesComplete) {
          return false
        }
      }
      const previousCount = this.profiles.size
      const previousDefault = this.defaultProfileId
      const previousDefaultSource = this.getDefaultProfile().source
      if (meta.defaultSource && previousDefaultSource === null) {
        this.resetDefaultProfile(meta.defaultSource)
      }
      const hydrated = this.hydrateFromPersisted(meta.profiles)
      if (this.defaultProfileId === null) {
        this.syncDefaultProfileId(meta.defaultProfileId)
      }
      this.profiles.invalidateSessionIndex()
      this.persistedProfilesComplete = hydrated && (profilesRead || fileMissing === true)
      if (
        this.persistedProfilesComplete ||
        this.profiles.size !== previousCount ||
        this.defaultProfileId !== previousDefault ||
        this.getDefaultProfile().source !== previousDefaultSource
      ) {
        this.onProfilesChanged?.()
      }
      return true
    })().finally(() => {
      if (this.recoveryInFlight === recovery) {
        this.recoveryInFlight = null
      }
    })
    this.recoveryInFlight = recovery
    return recovery
  }

  /** Lists profiles alongside whether persisted profile metadata was completely read. */
  async listProfilesWithStatus(): Promise<{
    profiles: BrowserSessionProfile[]
    complete: boolean
  }> {
    await this.retryHydrateIfIncomplete()
    return {
      profiles: this.listProfiles(),
      complete: this.persistedProfilesComplete
    }
  }

  listMaterializedProfiles(): BrowserSessionProfile[] {
    return [...this.profiles.values()].filter(
      (profile) => !this.lazyInit.isDeferred(profile.partition)
    )
  }

  /** Never materializes deferred profile sessions when probing unrelated sessions. */
  profileIdForSession(candidate: Electron.Session): string | null {
    if (candidate === session.defaultSession) {
      return null
    }
    return this.profiles.idForSession(
      candidate,
      (partition) => session.fromPartition(partition),
      (partition) => this.lazyInit.isDeferred(partition)
    )
  }

  /** The local browser profile a partition belongs to; tabs attach only in these. */
  profileIdForPartition = (partition: string): string | null =>
    this.profiles.idForPartition(partition)

  resolvePartition = (profileId: string | null | undefined): string =>
    this.resolveKnownPartition(profileId) ?? this.defaultPartition

  resolveKnownPartition = (profileId: string | null | undefined): string | null =>
    !profileId ? this.defaultPartition : (this.profiles.get(profileId)?.partition ?? null)

  setupRoutePartitionPolicies(partition: string, browserProfileId: string): Promise<void> {
    this.requireRouteBrowserProfile(browserProfileId)
    return installBrowserRoutePartitionPolicies(this.profiles.get(browserProfileId)!, partition)
  }

  requireRouteBrowserProfile(browserProfileId: string): void {
    if (!this.profiles.has(browserProfileId)) {
      throw new Error('browser_route_partition_profile_unavailable')
    }
  }

  clearRoutePartitionPolicies = (partition: string): void =>
    clearBrowserRoutePartitionPolicies(partition)

  createProfile(
    scope: BrowserSessionProfileScope,
    label: string,
    owner?: BrowserSessionProfile['owner']
  ): Promise<BrowserSessionProfile | null> {
    return createBrowserSessionProfile(this.lifecycleContext(), scope, label, owner)
  }

  updateProfileSource(
    profileId: string,
    source: BrowserSessionProfile['source']
  ): BrowserSessionProfile | null {
    return updateBrowserSessionProfileSource(this.lifecycleContext(), profileId, source)
  }

  deleteProfile(profileId: string): Promise<boolean> {
    return deleteBrowserSessionProfile(this.lifecycleContext(), profileId, () =>
      this.onProfileDeleted?.(profileId)
    )
  }

  /** Clears every cookie in one profile's own jar; false for an unknown profile or a failed clear. */
  clearProfileSessionCookies(profileId: string): Promise<boolean> {
    return clearBrowserProfileCookies(this.lifecycleContext(), profileId).catch(() => false)
  }

  /** False when it rejected an entry: a profile on disk the registry lacks, not a deleted one. */
  hydrateFromPersisted(profiles: BrowserSessionProfile[]): boolean {
    const valid = profiles.filter((profile) =>
      isValidPersistedBrowserSessionProfile(profile, this.activeOrcaProfileId)
    )
    for (const profile of valid) {
      this.profiles.set(profile.id, profile)
      if (profile.partition !== this.defaultPartition) {
        this.lazyInit.deferIfUnmaterialized(profile.partition)
      }
    }
    return valid.length === profiles.length
  }
}

export const browserSessionRegistry = new BrowserSessionRegistry()
