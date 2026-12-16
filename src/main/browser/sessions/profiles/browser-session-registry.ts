import { withCookieReplayScratch } from '../../cookies/staging/browser-cookie-replay-scratch'
import { app, session } from 'electron'
import { join } from 'node:path'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import '../../../../shared/orca-profiles/constants'
import { ORCA_BROWSER_PARTITION } from '../../../../shared/browser/browser-session-partition'
import {
  DEFAULT_LOCAL_ORCA_PROFILE_ID,
  getOrcaProfileBrowserDefaultPartition
} from '../../../../shared/orca-profiles/orca-profiles'
import type {
  BrowserSessionProfile,
  BrowserSessionProfileScope
} from '../../../../shared/browser/workspaces/browser-workspace-types'
import {
  BROWSER_SESSION_META_FILE_NAME,
  didReadBrowserSessionMeta,
  getCachedBrowserExtensionEnabledIds,
  loadBrowserSessionMeta,
  persistBrowserSessionMeta,
  type BrowserSessionMeta,
  type BrowserSessionMetaUpdate
} from './browser-session-meta-store'
import { assertCookieCopyProfiles } from './browser-session-persisted-profile-validation'
import { BrowserSessionProfileMap } from './browser-session-profile-map'
import {
  BrowserSessionLazyInitializer,
  type EnsureBrowserSessionInitOptions
} from './browser-session-lazy-init'
import {
  clearBrowserProfileCookies,
  createBrowserSessionProfile,
  deleteBrowserSessionProfile,
  updateBrowserSessionProfileSource,
  type BrowserSessionProfileLifecycleContext
} from './browser-session-profile-lifecycle'
import {
  clearBrowserRoutePartitionPolicies,
  installBrowserRoutePartitionPolicies
} from '../../routing/sessions/browser-session-route-policies'
import { browserExtensionSourceProfileId as sourceProfileId } from '../../extensions/profile-sessions/browser-extension-route-profiles'
import { attachBrowserExtensionsToProfileSession } from '../../extensions/profile-sessions/browser-extension-session-loader'
import { attachProfileExtensions } from './browser-session-extension-attach'

type ExtensionIdListUpdate = (byProfile: Record<string, string[]>) => Record<string, string[]>

export type BrowserSessionRegistryProfileOptions = {
  orcaProfileId: string
  profileDirectory: string
}

// This registry supplies the partition allowlist used by will-attach-webview.
class BrowserSessionRegistry {
  private readonly profiles = new BrowserSessionProfileMap()
  private readonly lazyInit = new BrowserSessionLazyInitializer(this.profiles)
  private activeOrcaProfileId = DEFAULT_LOCAL_ORCA_PROFILE_ID
  private metadataPathOverride: string | null = null
  private defaultPartition = ORCA_BROWSER_PARTITION
  // Why: profiles change from IPC, the CLI and managed-profile owners; open windows and paired clients only learn of it here.
  onProfilesChanged: ((hostId?: ExecutionHostId) => void) | null = null
  onProfileDeleted: ((profileId: string) => Promise<void>) | null = null

  constructor() {
    // At module load the active profile directory is not known yet.
    this.profiles.resetDefaultProfile(this.defaultPartition, null)
  }

  configureForOrcaProfile(
    options: BrowserSessionRegistryProfileOptions
  ): BrowserSessionMeta | undefined {
    this.activeOrcaProfileId = options.orcaProfileId
    this.metadataPathOverride = join(options.profileDirectory, BROWSER_SESSION_META_FILE_NAME)
    this.defaultPartition = getOrcaProfileBrowserDefaultPartition(options.orcaProfileId)
    this.profiles.clear()
    this.lazyInit.reset()
    const meta = this.loadPersistedMeta()
    this.profiles.resetDefaultProfile(this.defaultPartition, meta.defaultSource)
    return didReadBrowserSessionMeta(this.metadataPath) ? meta : undefined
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
  initializeBrowserSessionsFromPersistedState(): boolean {
    const meta = this.loadPersistedMeta()
    this.profiles.restoreDefaultSource(meta.defaultSource)
    const hydrated = this.hydrate(meta)

    // Defer default profile partition creation until a restored tab or first browser action needs it.
    this.lazyInit.deferIfUnmaterialized(this.getDefaultProfile().partition)
    this.profiles.invalidateSessionIndex()
    return hydrated && didReadBrowserSessionMeta(this.metadataPath)
  }

  isPartitionDeferred(partition: string): boolean {
    return this.lazyInit.isDeferred(partition)
  }

  needsSessionInitialization(partition: string): boolean {
    return this.lazyInit.needsInitialization(partition)
  }

  ensureSessionInitialized(
    partition: string,
    options?: EnsureBrowserSessionInitOptions
  ): Promise<void> {
    return this.lazyInit.ensureInitialized(partition, options)
  }

  whenSessionInitializing(partition: string): Promise<void> | null {
    return this.lazyInit.whenInitializing(partition)
  }

  /** Extensions start on demand for local profiles, including those used by routed pages. */
  attachExtensions(profileId: string): Promise<boolean> {
    return attachProfileExtensions(profileId, {
      profiles: this.profiles,
      lazyInit: this.lazyInit,
      attach: (profile) =>
        attachBrowserExtensionsToProfileSession(profile, this.getEnabledExtensionIds(profile.id))
    })
  }

  /** A remote page's session uses its local profile's list. */
  getEnabledExtensionIds(pageProfileId: string): string[] {
    const profileId = sourceProfileId(pageProfileId)
    const cached = getCachedBrowserExtensionEnabledIds(this.metadataPath, profileId)
    return cached ?? this.loadPersistedMeta().enabledExtensionIdsByProfileId[profileId] ?? []
  }

  updateEnabledExtensionIds(update: ExtensionIdListUpdate): void {
    this.persistMeta((meta) => ({
      enabledExtensionIdsByProfileId: update(meta.enabledExtensionIdsByProfileId)
    }))
  }

  getPinnedExtensionIds(profileId: string): string[] {
    return this.loadPersistedMeta().pinnedExtensionIdsByProfileId[sourceProfileId(profileId)] ?? []
  }

  updatePinnedExtensionIds(update: ExtensionIdListUpdate): void {
    this.persistMeta((meta) => ({
      pinnedExtensionIdsByProfileId: update(meta.pinnedExtensionIdsByProfileId)
    }))
  }

  reloadProfilesForCookieCopy(): BrowserSessionProfile[] {
    const meta = this.loadPersistedMeta(true)
    assertCookieCopyProfiles(meta.profiles, this.listProfiles(), this.activeOrcaProfileId)
    this.hydrate(meta)
    return [this.getDefaultProfile(), ...meta.profiles]
  }

  private hydrate(meta: BrowserSessionMeta): boolean {
    return this.profiles.hydrateFromPersisted(
      meta.profiles,
      this.activeOrcaProfileId,
      (partition) => this.lazyInit.deferIfUnmaterialized(partition)
    )
  }

  private lifecycleContext(): BrowserSessionProfileLifecycleContext {
    return {
      profiles: this.profiles,
      lazyInit: this.lazyInit,
      hydrateProfiles: () => {
        const meta = this.loadPersistedMeta(true)
        this.profiles.resetDefaultProfile(this.defaultPartition, meta.defaultSource)
        this.hydrate(meta)
      },
      persistMeta: (updates) => this.persistMeta(updates, true),
      consumePendingCookieImport: async (partition) =>
        (await this.preparePendingCookieCleanup(partition, true))(),
      clearPendingCookieImport: async (partition) =>
        (await this.preparePendingCookieCleanup(partition))(),
      onProfilesChanged: () => this.onProfilesChanged?.(),
      activeOrcaProfileId: this.activeOrcaProfileId
    }
  }

  async applyPendingCookieImport(meta?: BrowserSessionMeta): Promise<void> {
    if (!Object.keys((meta ?? this.loadPersistedMeta()).pendingCookieImports).length) {
      return withCookieReplayScratch(this.activeOrcaProfileId)
    }
    const staging = await import('../../cookies/staging/browser-session-cookie-staging')
    await withCookieReplayScratch(this.activeOrcaProfileId, (tempRoot) =>
      staging.applyPendingBrowserCookieImports({
        resolveMetadataPath: () => this.metadataPath,
        defaultPartition: this.defaultPartition,
        activeOrcaProfileId: this.activeOrcaProfileId,
        tempRoot
      })
    )
  }

  async preparePendingCookieCleanup(partition: string, consumeOnly = false): Promise<() => void> {
    const staging = await import('../../cookies/staging/browser-session-cookie-staging')
    return () =>
      staging.clearPendingBrowserCookieImport({
        resolveMetadataPath: () => this.metadataPath,
        defaultPartition: this.defaultPartition,
        partition,
        consumeOnly
      })
  }

  getDefaultProfile(): BrowserSessionProfile {
    return this.profiles.get('default')!
  }

  getProfile(profileId: string): BrowserSessionProfile | null {
    return this.profiles.get(profileId) ?? null
  }

  listProfiles(): BrowserSessionProfile[] {
    return [...this.profiles.values()]
  }

  listMaterializedProfiles(): BrowserSessionProfile[] {
    return this.listProfiles().filter(({ partition }) => !this.lazyInit.isDeferred(partition))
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
  profileIdForPartition(partition: string): string | null {
    return this.profiles.idForPartition(partition)
  }

  resolvePartition(profileId: string | null | undefined): string {
    return this.resolveKnownPartition(profileId) ?? this.defaultPartition
  }

  resolveKnownPartition(profileId: string | null | undefined): string | null {
    return profileId ? (this.profiles.get(profileId)?.partition ?? null) : this.defaultPartition
  }

  setupRoutePartitionPolicies(partition: string, browserProfileId: string): Promise<void> {
    this.requireRouteBrowserProfile(browserProfileId)
    // SSH drops failed preparations, so a new preparation gets a fresh bounded wait.
    return installBrowserRoutePartitionPolicies(this.profiles.get(browserProfileId)!, partition, {
      retryWait: true
    })
  }

  requireRouteBrowserProfile(browserProfileId: string): void {
    if (!this.profiles.has(browserProfileId)) {
      throw new Error('browser_route_partition_profile_unavailable')
    }
  }

  clearRoutePartitionPolicies(partition: string): void {
    clearBrowserRoutePartitionPolicies(partition)
  }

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
}

export const browserSessionRegistry = new BrowserSessionRegistry()
