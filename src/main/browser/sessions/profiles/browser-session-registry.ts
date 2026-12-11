import { app, session } from 'electron'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import '../../../../shared/orca-profiles/constants'
import { ORCA_BROWSER_PARTITION } from '../../../../shared/browser/browser-session-partition'
import {
  DEFAULT_LOCAL_ORCA_PROFILE_ID,
  getOrcaProfileBrowserDefaultPartition,
  getOrcaProfileBrowserSessionPartition
} from '../../../../shared/orca-profiles/orca-profiles'
import type {
  BrowserSessionProfile,
  BrowserSessionProfileScope
} from '../../../../shared/browser/workspaces/browser-workspace-types'
import * as metaStore from './browser-session-meta-store'
import { installBrowserSessionPartitionPolicies } from '../partition-policies/browser-session-partition-policies'
import * as profileReadiness from './browser-session-profile-readiness'
import { isValidPersistedBrowserSessionProfile } from './browser-session-persisted-profile-validation'
import { BrowserSessionProfileMap } from './browser-session-profile-map'
import { recordRetiredBrowserSessionProfileUserAgentMigration } from '../../identity/mode/browser-retired-profile-identity-inspection'
import {
  clearBrowserRoutePartitionPolicies,
  installBrowserRoutePartitionPolicies
} from '../../routing/sessions/browser-session-route-policies'
import {
  attachBrowserExtensionsToProfileSession,
  getBrowserExtensionSessionForProfile
} from '../../extensions/profile-sessions/browser-extension-session-loader'
import {
  browserExtensionRouteSessionProfile as routeSessionProfile,
  browserExtensionSourceProfileId as sourceProfileId
} from '../../extensions/profile-sessions/browser-extension-route-profiles'
import { isBrowserExtensionSupportEnabled } from '../../extensions/browser-extension-support'

type ExtensionIdListKey = 'enabledExtensionIdsByProfileId' | 'pinnedExtensionIdsByProfileId'
type ExtensionIdListUpdate = (byProfile: Record<string, string[]>) => Record<string, string[]>

export type BrowserSessionRegistryProfileOptions = {
  orcaProfileId: string
  profileDirectory: string
}

// This registry supplies the partition allowlist used by will-attach-webview.

class BrowserSessionRegistry {
  private readonly profiles = new BrowserSessionProfileMap()
  private readonly materialization = new profileReadiness.BrowserSessionMaterializationState()
  private activeOrcaProfileId = DEFAULT_LOCAL_ORCA_PROFILE_ID
  private metadataPathOverride: string | null = null
  private defaultPartition = ORCA_BROWSER_PARTITION
  // Why: profiles change from IPC, the CLI and managed-profile owners; open windows and paired clients only learn of it here.
  onProfilesChanged: (() => void) | null = null
  onProfileDeleted: ((profileId: string) => Promise<void>) | null = null

  constructor() {
    this.resetDefaultProfile()
  }

  configureForOrcaProfile(options: BrowserSessionRegistryProfileOptions): void {
    this.activeOrcaProfileId = options.orcaProfileId
    this.metadataPathOverride = join(
      options.profileDirectory,
      metaStore.BROWSER_SESSION_META_FILE_NAME
    )
    this.defaultPartition = getOrcaProfileBrowserDefaultPartition(options.orcaProfileId)
    this.profiles.clear()
    this.materialization.reset()
    this.resetDefaultProfile()
  }

  private resetDefaultProfile(): void {
    this.profiles.set('default', {
      id: 'default',
      scope: 'default',
      partition: this.defaultPartition,
      label: 'Default',
      source: this.loadPersistedMeta().defaultSource
    })
  }

  private get metadataPath(): string {
    return (
      this.metadataPathOverride ??
      join(app.getPath('userData'), metaStore.BROWSER_SESSION_META_FILE_NAME)
    )
  }

  private persistMeta(updates: Partial<metaStore.BrowserSessionMeta>): void {
    metaStore.persistBrowserSessionMeta(() => this.metadataPath, this.defaultPartition, updates)
  }

  private persistProfiles(): void {
    this.persistMeta({ profiles: this.nonDefaultProfiles() })
  }
  private loadPersistedMeta(): metaStore.BrowserSessionMeta {
    return metaStore.loadBrowserSessionMeta(() => this.metadataPath, this.defaultPartition)
  }

  // Restore profiles and their policies before any webview loads; false when the saved profiles could not be read.
  initializeBrowserSessionsFromPersistedState(options?: { eagerMaterialize?: boolean }): boolean {
    const eagerMaterialize = options?.eagerMaterialize !== false
    this.materialization.setDeferred(!eagerMaterialize)
    const meta = this.loadPersistedMeta()
    recordRetiredBrowserSessionProfileUserAgentMigration(meta.profiles, this.activeOrcaProfileId)
    if (meta.defaultSource) {
      const current = this.profiles.get('default')
      if (current && current.source === null) {
        this.profiles.set('default', { ...current, source: meta.defaultSource })
      }
    }
    const hydrated = this.hydrateFromPersisted(meta.profiles, eagerMaterialize)
    if (eagerMaterialize) {
      this.ensureProfileSessionMaterialized('default')
    }
    return hydrated && metaStore.didReadBrowserSessionMeta(this.metadataPath)
  }

  ensureProfileSessionMaterialized(profileId: string): void {
    this.materialization.ensureMaterialized(this.profiles.get(profileId))
  }

  ensureProfileSessionReady(profileId: string): Promise<void> {
    return this.materialization.ensureReady(this.profiles.get(profileId))
  }

  /**
   * Starts a profile's extensions when it gets a page or Settings acts on them, never at launch, and
   * they stop once it has none. A local profile, or an SSH or This-device page's session running a
   * local profile's extensions; never a doc preview.
   */
  attachExtensions(profileId: string): void {
    const profile = this.profiles.get(profileId) ?? routeSessionProfile(profileId)
    if (
      profile &&
      isBrowserExtensionSupportEnabled() &&
      !getBrowserExtensionSessionForProfile(profileId)
    ) {
      attachBrowserExtensionsToProfileSession(profile, this.getEnabledExtensionIds(profileId))
    }
  }

  /** A remote page's session uses its local profile's list. */
  getEnabledExtensionIds(pageProfileId: string): string[] {
    const profileId = sourceProfileId(pageProfileId)
    const cached = metaStore.getCachedBrowserExtensionEnabledIds(this.metadataPath, profileId)
    return cached ?? this.loadPersistedMeta().enabledExtensionIdsByProfileId[profileId] ?? []
  }

  updateEnabledExtensionIds(update: ExtensionIdListUpdate): void {
    this.updateExtensionIdList('enabledExtensionIdsByProfileId', update)
  }

  getPinnedExtensionIds(profileId: string): string[] {
    return this.loadPersistedMeta().pinnedExtensionIdsByProfileId[sourceProfileId(profileId)] ?? []
  }

  updatePinnedExtensionIds(update: ExtensionIdListUpdate): void {
    this.updateExtensionIdList('pinnedExtensionIdsByProfileId', update)
  }

  private updateExtensionIdList(key: ExtensionIdListKey, update: ExtensionIdListUpdate): void {
    this.persistMeta({ [key]: update(this.loadPersistedMeta()[key]) })
  }

  async applyPendingCookieImport(): Promise<void> {
    try {
      if (Object.keys(this.loadPersistedMeta().pendingCookieImports).length === 0) {
        return
      }
    } catch {
      return
    }
    await profileReadiness.runPendingBrowserCookieImport({
      resolveMetadataPath: () => this.metadataPath,
      defaultPartition: this.defaultPartition,
      activeOrcaProfileId: this.activeOrcaProfileId
    })
  }

  clearPendingCookieImport(partition: string): Promise<void> {
    return profileReadiness.clearPendingBrowserCookieImportForPartition({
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
    return this.materialization.filterMaterialized(this.listProfiles())
  }
  profileIdForSession(candidate: Electron.Session): string | null {
    return (
      this.listMaterializedProfiles().find((p) => session.fromPartition(p.partition) === candidate)
        ?.id ?? null
    )
  }
  profileIdForPartition(partition: string): string | null {
    return this.profiles.idForPartition(partition)
  }
  resolvePartition(profileId: string | null | undefined): string {
    return this.resolveKnownPartition(profileId) ?? this.defaultPartition
  }
  resolveKnownPartition(profileId: string | null | undefined): string | null {
    return !profileId ? this.defaultPartition : (this.profiles.get(profileId)?.partition ?? null)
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

  async createProfile(
    scope: BrowserSessionProfileScope,
    label: string,
    owner?: BrowserSessionProfile['owner']
  ): Promise<BrowserSessionProfile | null> {
    // IPC callers can pass values outside the TypeScript scope union.
    if (scope !== 'isolated' && scope !== 'imported') {
      return null
    }
    const id = randomUUID()
    const partition = getOrcaProfileBrowserSessionPartition(this.activeOrcaProfileId, id)
    const profile: BrowserSessionProfile = { id, scope, partition, label, source: null, owner }
    try {
      await installBrowserSessionPartitionPolicies(profile)
      this.materialization.markMaterialized(partition)
    } catch (error) {
      await profileReadiness.retireFailedProfileCreation(partition)
      throw error
    }
    this.profiles.set(id, profile)
    this.persistProfiles()
    void profileReadiness.startTrackingCreatedProfileCookies(profile).catch(() => {})
    this.onProfilesChanged?.()
    return profile
  }

  updateProfileSource(
    profileId: string,
    source: BrowserSessionProfile['source']
  ): BrowserSessionProfile | null {
    const profile = this.profiles.get(profileId)
    if (!profile) {
      return null
    }
    const updated = { ...profile, source }
    this.profiles.set(profileId, updated)
    if (profileId === 'default') {
      this.persistMeta({ defaultSource: source })
    } else {
      this.persistProfiles()
    }
    this.onProfilesChanged?.()
    return updated
  }

  async deleteProfile(profileId: string): Promise<boolean> {
    const profile = this.profiles.get(profileId)
    if (
      !profile ||
      profile.scope === 'default' ||
      !(await import('./browser-profile-owned-stores')).forgetBrowserProfileOwnedStores(profileId)
    ) {
      return false
    }
    this.profiles.delete(profileId)
    this.materialization.forget(profileId, profile.partition)
    this.persistProfiles()
    this.onProfilesChanged?.()
    this.persistMeta(
      metaStore.forgetBrowserSessionProfileMeta(
        this.loadPersistedMeta(),
        profile,
        this.defaultPartition
      )
    )
    await profileReadiness.retireDeletedProfileResources(profile, () =>
      this.onProfileDeleted?.(profileId)
    )
    return true
  }

  async clearProfileSessionCookies(profileId: string): Promise<boolean> {
    const profile = this.profiles.get(profileId)
    if (!profile) {
      return false
    }
    try {
      this.profiles.set(profileId, { ...profile, source: null })
      const pendingCookieImports = { ...this.loadPersistedMeta().pendingCookieImports }
      delete pendingCookieImports[profile.partition]
      this.persistMeta(
        profileId === 'default'
          ? { defaultSource: null, pendingCookieDbPath: null, pendingCookieImports }
          : { profiles: this.nonDefaultProfiles(), pendingCookieImports }
      )
      this.onProfilesChanged?.()
      await profileReadiness.clearProfileSessionCookieJar(profile, this.materialization)
      return true
    } catch {
      return false
    }
  }

  private nonDefaultProfiles(): BrowserSessionProfile[] {
    return [...this.profiles.values()].filter((p) => p.id !== 'default')
  }

  /** False when it rejected an entry: a profile on disk the registry lacks, not a deleted one. */
  hydrateFromPersisted(profiles: BrowserSessionProfile[], eagerMaterialize = true): boolean {
    const valid = profiles.filter((p) =>
      isValidPersistedBrowserSessionProfile(p, this.activeOrcaProfileId)
    )
    for (const profile of valid) {
      this.profiles.set(profile.id, profile)
      if (eagerMaterialize && profile.partition !== this.defaultPartition) {
        this.ensureProfileSessionMaterialized(profile.id)
      }
    }
    return valid.length === profiles.length
  }
}

export const browserSessionRegistry = new BrowserSessionRegistry()
