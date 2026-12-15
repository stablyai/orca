import { app, session } from 'electron'
import { join } from 'node:path'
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
  type BrowserSessionMeta
} from './browser-session-meta-store'
import { isValidPersistedBrowserSessionProfile } from './browser-session-persisted-profile-validation'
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
}

// This registry supplies the partition allowlist used by will-attach-webview.

class BrowserSessionRegistry {
  private readonly profiles = new BrowserSessionProfileMap()
  private readonly lazyInit = new BrowserSessionLazyInitializer(this.profiles)
  private activeOrcaProfileId = DEFAULT_LOCAL_ORCA_PROFILE_ID
  private metadataPathOverride: string | null = null
  private defaultPartition = ORCA_BROWSER_PARTITION
  // Why: profiles change from IPC, the CLI and managed-profile owners; open windows and paired clients only learn of it here.
  onProfilesChanged: (() => void) | null = null
  onProfileDeleted: ((profileId: string) => Promise<void>) | null = null

  constructor() {
    // At module load the active profile directory is not known yet.
    this.resetDefaultProfile(null)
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
    this.resetDefaultProfile(meta.defaultSource)
    return didReadBrowserSessionMeta(this.metadataPath) ? meta : undefined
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

  private persistMeta(updates: Partial<BrowserSessionMeta>): void {
    persistBrowserSessionMeta(() => this.metadataPath, this.defaultPartition, updates)
  }

  private persistProfiles(): void {
    this.persistMeta({ profiles: [...this.profiles.values()].filter((p) => p.id !== 'default') })
  }

  private loadPersistedMeta(): BrowserSessionMeta {
    return loadBrowserSessionMeta(() => this.metadataPath, this.defaultPartition)
  }

  // Restore persisted profile metadata without eagerly materializing Chromium StoragePartitions.
  initializeBrowserSessionsFromPersistedState(): boolean {
    const meta = this.loadPersistedMeta()
    if (meta.defaultSource) {
      const current = this.profiles.get('default')
      if (current && current.source === null) {
        this.profiles.set('default', { ...current, source: meta.defaultSource })
      }
    }
    const hydrated = this.hydrateFromPersisted(meta.profiles)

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

  /**
   * Starts a profile's extensions when it gets a page or Settings acts on them, never at launch, and
   * they stop once it has none. A local profile, or an SSH or This-device page's session running a
   * local profile's extensions; never a doc preview.
   */
  attachExtensions(profileId: string): void {
    const localProfile = this.profiles.get(profileId)
    const profile = localProfile ?? routeSessionProfile(profileId)
    if (
      !profile ||
      !isBrowserExtensionSupportEnabled() ||
      getBrowserExtensionSessionForProfile(profileId)
    ) {
      return
    }
    const attach = (): void => {
      const sess = attachBrowserExtensionsToProfileSession(
        profile,
        this.getEnabledExtensionIds(profileId)
      )
      if (sess) {
        trackAttachedBrowserExtensionSessionIdle(profileId, sess, () =>
          this.attachExtensions(profileId)
        )
      }
    }
    const sessionWait = this.lazyInit.pendingExtensionAttachWait(
      profile.partition,
      localProfile !== undefined
    )
    if (sessionWait) {
      void sessionWait.then(
        () => {
          const current = this.profiles.get(profileId) ?? routeSessionProfile(profileId)
          if (
            current?.partition === profile.partition &&
            isBrowserExtensionSupportEnabled() &&
            !getBrowserExtensionSessionForProfile(profileId)
          ) {
            attach()
          }
        },
        (error: unknown) => {
          console.warn('[browser-session] Deferred session init failed on extension attach:', error)
        }
      )
      return
    }
    attach()
  }

  /** A remote page's session uses its local profile's list. */
  getEnabledExtensionIds(pageProfileId: string): string[] {
    const profileId = sourceProfileId(pageProfileId)
    const cached = getCachedBrowserExtensionEnabledIds(this.metadataPath, profileId)
    return cached ?? this.loadPersistedMeta().enabledExtensionIdsByProfileId[profileId] ?? []
  }

  updateEnabledExtensionIds(update: ExtensionIdListUpdate): void {
    this.persistMeta({
      enabledExtensionIdsByProfileId: update(
        this.loadPersistedMeta().enabledExtensionIdsByProfileId
      )
    })
  }

  getPinnedExtensionIds(profileId: string): string[] {
    return this.loadPersistedMeta().pinnedExtensionIdsByProfileId[sourceProfileId(profileId)] ?? []
  }

  updatePinnedExtensionIds(update: ExtensionIdListUpdate): void {
    this.persistMeta({
      pinnedExtensionIdsByProfileId: update(this.loadPersistedMeta().pinnedExtensionIdsByProfileId)
    })
  }

  private lifecycleContext(): BrowserSessionProfileLifecycleContext {
    return {
      profiles: this.profiles,
      lazyInit: this.lazyInit,
      loadPersistedMeta: () => this.loadPersistedMeta(),
      persistMeta: (updates) => this.persistMeta(updates),
      persistProfiles: () => this.persistProfiles(),
      clearPendingCookieImport: (partition) => this.clearPendingCookieImport(partition),
      onProfilesChanged: () => this.onProfilesChanged?.(),
      defaultPartition: this.defaultPartition,
      activeOrcaProfileId: this.activeOrcaProfileId
    }
  }

  async applyPendingCookieImport(meta?: BrowserSessionMeta): Promise<void> {
    try {
      if (Object.keys((meta ?? this.loadPersistedMeta()).pendingCookieImports).length === 0) {
        return
      }
    } catch {
      return
    }
    const staging = await import('../../cookies/staging/browser-session-cookie-staging')
    staging.applyPendingBrowserCookieImports({
      resolveMetadataPath: () => this.metadataPath,
      defaultPartition: this.defaultPartition,
      activeOrcaProfileId: this.activeOrcaProfileId
    })
  }

  async clearPendingCookieImport(partition: string): Promise<void> {
    const staging = await import('../../cookies/staging/browser-session-cookie-staging')
    staging.clearPendingBrowserCookieImport({
      resolveMetadataPath: () => this.metadataPath,
      defaultPartition: this.defaultPartition,
      partition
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
  profileIdForPartition(partition: string): string | null {
    return this.profiles.idForPartition(partition)
  }

  resolvePartition(profileId: string | null | undefined): string {
    return this.resolveKnownPartition(profileId) ?? this.defaultPartition
  }

  resolveKnownPartition(profileId: string | null | undefined): string | null {
    if (!profileId) {
      return this.defaultPartition
    }
    return this.profiles.get(profileId)?.partition ?? null
  }

  setupRoutePartitionPolicies(partition: string, browserProfileId: string): Promise<void> {
    this.requireRouteBrowserProfile(browserProfileId)
    return installBrowserRoutePartitionPolicies(this.profiles.get(browserProfileId)!, partition)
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
    return clearBrowserProfileCookies(this.lifecycleContext(), profileId)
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
