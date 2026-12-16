import { join } from 'node:path'
import { compareAppVersions } from '../../../shared/app-lifecycle/identity/app-version'
import { pluginUpdateGrowsAccess } from '../../../shared/plugins/approval/plugin-update-access-growth'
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
}

type AutoUpdateInstaller = Pick<
  PluginMarketplaceInstaller,
  'readInstallLockfile' | 'findInstalledUpdateListing' | 'previewInstalledUpdate' | 'install'
>

/**
 * Installs catalog updates for enabled plugins when they ask for nothing new, like an editor's
 * extension auto-update. An update that grows access, or comes from a moved repository, is left
 * uninstalled and marked for review; the running version keeps running.
 */
export class PluginAutoUpdater {
  private readonly options: {
    pluginService: AutoUpdatePluginService
    installer: AutoUpdateInstaller
    firstSeen: Pick<PluginReleaseFirstSeenStore, 'firstSeen'>
    isEnabled: () => boolean
    refreshCatalogs: (stillAllowed: () => boolean) => Promise<unknown>
    refreshKillList: (stillAllowed: () => boolean) => Promise<unknown>
    approve: (
      pluginKey: string,
      reviewedFingerprint: string,
      stillAllowed: () => boolean
    ) => Promise<void>
    onChanged: (state: PluginAutoUpdateState, updatedNow: PluginAutoUpdateState['updated']) => void
    now?: () => number
  }
  private state: PluginAutoUpdateState = { updated: {}, needsReview: {} }
  private held: Record<string, PluginUpdateHold> = {}
  private revision = 0
  private running: { revision: number; promise: Promise<void> } | null = null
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

  /** Share a pass only within one enablement, draining any invalidated pass first. */
  run(): Promise<void> {
    const revision = this.revision
    const previous = this.running
    if (previous?.revision === revision) {
      return previous.promise
    }
    const stillAllowed = (): boolean => revision === this.revision && this.options.isEnabled()
    const start = (): Promise<void> => this.performRun(stillAllowed)
    const promise = (previous ? previous.promise.then(start, start) : start()).finally(() => {
      if (this.running?.promise === promise) {
        this.running = null
      }
    })
    this.running = { revision, promise }
    return promise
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
    this.revision += 1
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  private async performRun(stillAllowed: () => boolean): Promise<void> {
    if (!stillAllowed()) {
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
    if ((await hasMarketplaceInstall(readInstallLock)) && stillAllowed()) {
      await this.options
        .refreshCatalogs(stillAllowed)
        .catch((error) => console.warn('[plugins] auto-update kept cached catalogs:', error))
    }
    // Why once, lazily: the kill list can be hours old, so take a fresh copy only when about to install.
    let killListFresh: Promise<void> | null = null
    const refreshKillList = (): Promise<void> =>
      (killListFresh ??= this.options.refreshKillList(stillAllowed).then(() => undefined))
    const updatedNow: PluginAutoUpdateState['updated'] = {}
    const pendingApproval: PluginAutoUpdateState['needsReview'] = {}
    let needsReview: PluginAutoUpdateState['needsReview'] = {}
    let held: Record<string, PluginUpdateHold> = {}
    for (const plugin of this.options.pluginService.getDiscovered()) {
      if (!stillAllowed()) {
        break
      }
      if (isInvalidDiscoveredPlugin(plugin)) {
        continue
      }
      try {
        const verdict = await this.updateOne(
          plugin,
          startedAt,
          refreshKillList,
          readInstallLock,
          stillAllowed
        )
        // Why logged: a headless or remote host has no toast, so the log is the only record.
        if (verdict?.kind === 'updated') {
          updatedNow[plugin.pluginKey] = verdict.version
          console.info(`[plugins] auto-updated ${plugin.pluginKey} to ${verdict.version}`)
        } else if (verdict?.kind === 'needs-review') {
          if (verdict.held) {
            needsReview[plugin.pluginKey] = verdict.version
            held[plugin.pluginKey] = { version: verdict.version, reason: verdict.held }
          } else {
            pendingApproval[plugin.pluginKey] = verdict.version
          }
          console.info(`[plugins] update ${verdict.version} of ${plugin.pluginKey} needs review`)
        }
      } catch (error) {
        console.warn(`[plugins] auto-update skipped ${plugin.pluginKey}:`, error)
      }
    }
    if (!stillAllowed()) {
      const committed = [...Object.keys(updatedNow), ...Object.keys(pendingApproval)]
      if (!committed.length) {
        return
      }
      // Only completed installs can supersede the last full pass's review decisions.
      needsReview = { ...this.state.needsReview }
      held = { ...this.held }
      for (const key of committed) {
        delete needsReview[key]
        delete held[key]
      }
    }
    Object.assign(needsReview, pendingApproval)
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
    readInstallLock: () => Promise<PluginLockfile>,
    runAllowed: () => boolean
  ): Promise<{
    kind: 'updated' | 'needs-review'
    version: string
    held?: PluginUpdateHold['reason']
  } | null> {
    const { pluginService, installer } = this.options
    // Why approved only: a disabled or never-approved plugin is the user's to update.
    const { contentHash, consentFingerprint } = plugin
    const stillAllowed = (): boolean => {
      if (!runAllowed()) {
        return false
      }
      const live = readApprovedPredecessor(
        pluginService.options,
        pluginService.findValidPlugin(plugin.pluginKey)
      )
      return live?.contentHash === contentHash && live.consentFingerprint === consentFingerprint
    }
    if (!contentHash || !stillAllowed()) {
      return null
    }
    const lock = await readInstallLock()
    if (!stillAllowed()) {
      return null
    }
    const found = await installer.findInstalledUpdateListing(plugin.pluginKey, lock)
    // Why pinned only: an unpinned listing installs a branch head, which can move after the hold.
    const release = found?.listing.release
    if (
      !stillAllowed() ||
      !found ||
      !release ||
      found.listing.blockedByKillList ||
      compareAppVersions(release.version, plugin.manifest.version) <= 0
    ) {
      return null
    }
    // Why: the user rolled back from this release; only a newer one installs unasked.
    const pluginDir = join(getUserPluginsDir(pluginService.options.userDataPath), plugin.pluginKey)
    if ((await readPluginRolledBackFromVersion(pluginDir)) === release.version || !stillAllowed()) {
      return null
    }
    if (!found.officialCatalog) {
      const firstSeenAt = await this.options.firstSeen.firstSeen(
        plugin.pluginKey,
        `${release.version}@${release.commit}`,
        now
      )
      if (now - firstSeenAt < PLUGIN_AUTO_UPDATE_HOLD_BACK_MS || !stillAllowed()) {
        return null
      }
    }
    const preview = await installer.previewInstalledUpdate(plugin.pluginKey, stillAllowed)
    // Why: a catalog refresh or source switch since the hold check can list another release; install only the held one.
    if (
      !stillAllowed() ||
      preview.marketplaceSourceId !== found.listing.marketplaceSourceId ||
      preview.resolvedCommit !== release.commit ||
      preview.contentHash !== release.contentHash ||
      preview.contentHash === plugin.contentHash
    ) {
      return null
    }
    if (preview.repositoryMoved) {
      return { kind: 'needs-review', version: preview.manifest.version, held: 'repository' }
    }
    const accessGrowth = await readPreviewAccessGrowth(plugin, preview)
    if (!stillAllowed()) {
      return null
    }
    if (pluginUpdateGrowsAccess(accessGrowth)) {
      return { kind: 'needs-review', version: preview.manifest.version, held: 'access' }
    }
    // Why fail closed: without a current kill list a takedown could not stop this install.
    await refreshKillList()
    if (!stillAllowed()) {
      return null
    }
    const outcome: PluginCatalogInstallOutcome = await installCatalogReleaseWithApproval({
      pluginKey: plugin.pluginKey,
      pluginService,
      // Why at the last await: the user may turn auto-update off while this pass waits.
      install: async () =>
        stillAllowed()
          ? installer.install(preview, {
              requireInstalled: true,
              expectedInstalledContentHash: contentHash,
              trigger: 'auto_update',
              stillAllowed
            })
          : { ok: false, error: 'automatic update is no longer allowed' },
      approve: async (key, fingerprint) => {
        if (!runAllowed()) {
          throw new Error('automatic updates were turned off')
        }
        await this.options.approve(key, fingerprint, runAllowed)
      }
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
