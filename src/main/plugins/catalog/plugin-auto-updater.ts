import { join } from 'node:path'
import { compareAppVersions } from '../../../shared/app-lifecycle/identity/app-version'
import {
  pluginUpdateGrowsAccess,
  pluginUpdateNeedsApproval
} from '../../../shared/plugins/approval/plugin-update-access-growth'
import type {
  PluginAutoUpdateState,
  PluginUpdateHold
} from '../../../shared/plugins/catalog/plugin-update-policy'
import {
  getUserPluginsDir,
  isInvalidDiscoveredPlugin,
  type DiscoveredPlugin,
  type ValidDiscoveredPlugin
} from '../discovery/plugin-discovery'
import {
  installCatalogReleaseWithApproval,
  readApprovedPredecessor,
  readPreviewAccessGrowth,
  type PluginCatalogInstallOutcome
} from './plugin-update-approval'
import type { PluginLockfile } from '../../../shared/plugins/installation/plugin-install-lockfile'
import type { PluginPolicySource } from '../activation/plugin-activation-policy'
import type { PluginMarketplaceInstaller } from './plugin-marketplace-installer'
import { marketplaceInstallOf } from './plugin-marketplace-install-origin'
import type { PluginReleaseFirstSeenStore } from './plugin-release-first-seen-store'
import type { PluginService } from '../plugin-service'
import type { PluginServiceOptions } from '../plugin-service-options'
import { readPluginRolledBackFromVersion } from '../installation/plugin-rollback-candidate'

// Why half the hold: a release first seen one pass ago is old enough by the second pass, not the third.
export const PLUGIN_AUTO_UPDATE_INTERVAL_MS = 6 * 60 * 60 * 1000
/** Why: a release must stay listed this long before it installs unasked, so takedowns can land. */
export const PLUGIN_AUTO_UPDATE_HOLD_BACK_MS = 12 * 60 * 60 * 1000

type AutoUpdatePluginService = {
  readonly options: PluginPolicySource & Pick<PluginServiceOptions, 'userDataPath'>
  getDiscovered: () => readonly DiscoveredPlugin[]
  findValidPlugin: (pluginKey: string) => ValidDiscoveredPlugin | null
  refresh: () => Promise<void>
  isBeingRemoved: PluginService['isBeingRemoved']
  replaceVersion: PluginService['replaceVersion']
}

type AutoUpdateInstaller = Pick<
  PluginMarketplaceInstaller,
  'readInstallLockfile' | 'findInstalledUpdateListing' | 'previewInstalledUpdate' | 'install'
>

/**
 * Installs catalog updates for enabled plugins when they ask for nothing new, like an editor's
 * extension auto-update. An update that grows access, connects a chat app, or comes from a moved
 * repository, is left uninstalled and marked for review; the running version keeps running.
 */
export class PluginAutoUpdater {
  private readonly options: {
    pluginService: AutoUpdatePluginService
    installer: AutoUpdateInstaller
    firstSeen: Pick<PluginReleaseFirstSeenStore, 'firstSeen'>
    isEnabled: () => boolean
    refreshCatalogs: () => Promise<unknown>
    refreshKillList: () => Promise<unknown>
    approve: (pluginKey: string, reviewedFingerprint: string) => Promise<void>
    onChanged: (state: PluginAutoUpdateState, updatedNow: PluginAutoUpdateState['updated']) => void
    now?: () => number
  }
  private state: PluginAutoUpdateState = { updated: {}, needsReview: {} }
  private held: Record<string, PluginUpdateHold> = {}
  private running: Promise<void> | null = null
  private timer: ReturnType<typeof setInterval> | null = null

  constructor(options: PluginAutoUpdater['options']) {
    this.options = options
  }

  getState(): PluginAutoUpdateState {
    return this.state
  }

  /** Updates the last pass left uninstalled for review, and why; installed ones are not here. */
  getHeldForReview(): Readonly<Record<string, PluginUpdateHold>> {
    return this.held
  }

  /** One pass; concurrent callers share it. */
  run(): Promise<void> {
    this.running ??= this.performRun().finally(() => {
      this.running = null
    })
    return this.running
  }

  syncPeriodicRun(enabled: boolean, intervalMs = PLUGIN_AUTO_UPDATE_INTERVAL_MS): void {
    if (!enabled) {
      this.dispose()
      return
    }
    if (this.timer) {
      return
    }
    this.timer = setInterval(() => {
      void this.run().catch((error) => console.warn('[plugins] auto-update failed:', error))
    }, intervalMs)
    this.timer.unref?.()
  }

  dispose(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  private async performRun(): Promise<void> {
    if (!this.options.isEnabled()) {
      return
    }
    // Why before the refresh: a pass that starts exactly one hold later must see the hold as over.
    const startedAt = (this.options.now ?? Date.now)()
    // Why per pass: installs only rewrite their own entry, and preview/install reread the lock.
    let installLock: Promise<PluginLockfile> | null = null
    const readInstallLock = (): Promise<PluginLockfile> =>
      (installLock ??= this.options.installer.readInstallLockfile().catch((error: unknown) => {
        // Why: a transient read error fails only this plugin, as the per-plugin reads did.
        installLock = null
        throw error
      }))
    // Why: with no catalog installs nothing can update, so skip the catalog clones (#45214).
    if (await hasMarketplaceInstall(readInstallLock)) {
      await this.options
        .refreshCatalogs()
        .catch((error) => console.warn('[plugins] auto-update kept cached catalogs:', error))
    }
    // Why once, lazily: the kill list can be hours old, so take a fresh copy only when about to install.
    let killListFresh: Promise<void> | null = null
    const refreshKillList = (): Promise<void> =>
      (killListFresh ??= this.options.refreshKillList().then(() => undefined))
    const updatedNow: PluginAutoUpdateState['updated'] = {}
    const needsReview: PluginAutoUpdateState['needsReview'] = {}
    const held: Record<string, PluginUpdateHold> = {}
    for (const plugin of this.options.pluginService.getDiscovered()) {
      if (isInvalidDiscoveredPlugin(plugin) || !this.options.isEnabled()) {
        continue
      }
      try {
        const verdict = await this.updateOne(plugin, startedAt, refreshKillList, readInstallLock)
        // Why logged: a headless or remote host has no toast, so the log is the only record.
        if (verdict?.kind === 'updated') {
          updatedNow[plugin.pluginKey] = verdict.version
          console.info(`[plugins] auto-updated ${plugin.pluginKey} to ${verdict.version}`)
        } else if (verdict?.kind === 'needs-review') {
          needsReview[plugin.pluginKey] = verdict.version
          if (verdict.held) {
            held[plugin.pluginKey] = { version: verdict.version, reason: verdict.held }
          }
          console.info(`[plugins] update ${verdict.version} of ${plugin.pluginKey} needs review`)
        }
      } catch (error) {
        console.warn(`[plugins] auto-update skipped ${plugin.pluginKey}:`, error)
      }
    }
    const updated = { ...this.state.updated, ...updatedNow }
    for (const key of Object.keys(needsReview)) {
      delete updated[key]
    }
    this.state = { updated, needsReview }
    this.held = held
    this.options.onChanged(this.state, updatedNow)
  }

  private async updateOne(
    plugin: ValidDiscoveredPlugin,
    now: number,
    refreshKillList: () => Promise<void>,
    readInstallLock: () => Promise<PluginLockfile>
  ): Promise<{
    kind: 'updated' | 'needs-review'
    version: string
    held?: PluginUpdateHold['reason']
  } | null> {
    const { pluginService, installer } = this.options
    // Why approved only: a disabled or never-approved plugin is the user's to update.
    if (!readApprovedPredecessor(pluginService.options, plugin)) {
      return null
    }
    const found = await installer.findInstalledUpdateListing(
      plugin.pluginKey,
      await readInstallLock()
    )
    // Why pinned only: an unpinned listing installs a branch head, which can move after the hold.
    const release = found?.listing.release
    if (
      !found ||
      !release ||
      found.listing.blockedByKillList ||
      compareAppVersions(release.version, plugin.manifest.version) <= 0
    ) {
      return null
    }
    // Why: the user rolled back from this release; only a newer one installs unasked.
    const pluginDir = join(getUserPluginsDir(pluginService.options.userDataPath), plugin.pluginKey)
    if ((await readPluginRolledBackFromVersion(pluginDir)) === release.version) {
      return null
    }
    if (!found.officialCatalog) {
      const firstSeenAt = await this.options.firstSeen.firstSeen(
        plugin.pluginKey,
        `${release.version}@${release.commit}`,
        now
      )
      if (now - firstSeenAt < PLUGIN_AUTO_UPDATE_HOLD_BACK_MS) {
        return null
      }
    }
    const preview = await installer.previewInstalledUpdate(plugin.pluginKey)
    // Why: a catalog refresh or source switch since the hold check can list another release; install only the held one.
    if (
      preview.marketplaceSourceId !== found.listing.marketplaceSourceId ||
      preview.resolvedCommit !== release.commit ||
      preview.contentHash !== release.contentHash ||
      preview.contentHash === plugin.contentHash ||
      // Nobody is asked about a version that Orca would not run.
      preview.blockedByKillList
    ) {
      return null
    }
    if (preview.repositoryMoved) {
      return { kind: 'needs-review', version: preview.manifest.version, held: 'repository' }
    }
    const growth = await readPreviewAccessGrowth(plugin, preview)
    if (pluginUpdateNeedsApproval(growth)) {
      const held = pluginUpdateGrowsAccess(growth) ? 'access' : 'chat-app'
      return { kind: 'needs-review', version: preview.manifest.version, held }
    }
    // Why fail closed: without a current kill list a takedown could not stop this install.
    await refreshKillList()
    const outcome: PluginCatalogInstallOutcome = await installCatalogReleaseWithApproval({
      pluginKey: plugin.pluginKey,
      pluginService,
      // Why at the last await: the user may turn auto-update off while this pass waits.
      install: async () =>
        this.options.isEnabled()
          ? installer.install(preview, {
              requireInstalled: true,
              // Compared with this version only; the user may have gone back to another one meanwhile.
              expectedInstalledContentHash: plugin.contentHash ?? undefined,
              trigger: 'auto_update'
            })
          : { ok: false, error: 'automatic updates were turned off' },
      approve: this.options.approve
    })
    if (!outcome.ok) {
      throw new Error(outcome.error)
    }
    return outcome.needsReview
      ? { kind: 'needs-review', version: outcome.version }
      : { kind: 'updated', version: outcome.version }
  }
}

async function hasMarketplaceInstall(readLock: () => Promise<PluginLockfile>): Promise<boolean> {
  try {
    const lock = await readLock()
    return Object.values(lock.plugins).some((entry) => marketplaceInstallOf(entry) !== null)
  } catch {
    // Why fail open: an unreadable lock must not stop updates for plugins that need them.
    return true
  }
}
