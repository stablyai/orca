import { BrowserWindow } from 'electron'
import type { Store } from '../../persistence/loading-store/store'
import type { DesktopCore } from '../../core-desktop/desktop-core'
import type { PluginService } from '../../plugins/plugin-service'
import type { PluginAutoUpdater } from '../../plugins/catalog/plugin-auto-updater'
import type { PluginUpdateReviewNotices } from '../../plugins/catalog/plugin-update-review-notices'
import {
  isPluginAutoUpdateOn,
  type PluginAutoUpdateState,
  type PluginUpdateReviewNotice
} from '../../../shared/plugins/catalog/plugin-update-policy'
import { applyPluginConsent } from '../../plugins/activation/plugin-enablement'
import { isPluginSystemEffectivelyEnabled } from './idle-plugin-inventory'

const EMPTY_AUTO_UPDATE_STATE: PluginAutoUpdateState = { updated: {}, needsReview: {} }

export type LazyPluginAutoUpdaterDeps = {
  core: DesktopCore
  store: Store
  pluginService: PluginService
  pluginsDataDir: string
  getPluginBlock: (pluginKey: string) => unknown
}

export class LazyPluginAutoUpdater {
  private updater: PluginAutoUpdater | null = null
  private reviewNotices: PluginUpdateReviewNotices | null = null
  private pending: Promise<PluginAutoUpdater> | null = null
  private approvedRevision: number | null = null
  private runningRevision: number | null = null
  private disposed = false

  constructor(private readonly deps: LazyPluginAutoUpdaterDeps) {}

  getState(): PluginAutoUpdateState {
    return this.updater?.getState() ?? EMPTY_AUTO_UPDATE_STATE
  }

  takeReviewNotices(): Promise<PluginUpdateReviewNotice[]> {
    return this.reviewNotices?.take() ?? Promise.resolve([])
  }

  sync(enabled: boolean): void {
    if (this.disposed) {
      return
    }
    const discovery = this.deps.pluginService.getCurrentDiscovery()
    const revision = enabled && discovery?.enabled ? discovery.enablementRevision : null
    if (this.approvedRevision !== null && this.approvedRevision !== revision) {
      this.updater?.syncPeriodicRun(false)
    }
    this.approvedRevision = revision
    if (revision === null) {
      return
    }
    void this.load()
      .then(async (updater) => {
        if (this.runningRevision !== null && this.runningRevision !== this.approvedRevision) {
          // Join even timer-started work. An idle run exits while the revisions differ.
          await updater.run().catch(() => {})
        }
        if (this.approvedRevision !== revision) {
          return
        }
        this.runningRevision = revision
        updater.syncPeriodicRun(true)
        return updater.run()
      })
      .catch((error) => console.warn('[plugins] auto-update failed:', error))
  }

  dispose(): void {
    this.disposed = true
    this.approvedRevision = null
    this.updater?.dispose()
  }

  private load(): Promise<PluginAutoUpdater> {
    if (this.updater) {
      return Promise.resolve(this.updater)
    }
    if (!this.pending) {
      const { core, store, pluginService, pluginsDataDir, getPluginBlock } = this.deps
      const loadMarketplaceServices = core.ensurePluginMarketplaceServices
        ? core.ensurePluginMarketplaceServices()
        : Promise.resolve(
            core.pluginMarketplaceService && core.pluginMarketplaceInstaller
              ? {
                  marketplace: core.pluginMarketplaceService,
                  installer: core.pluginMarketplaceInstaller
                }
              : null
          )
      const pending = Promise.all([
        import('../../plugins/catalog/plugin-auto-updater'),
        import('../../plugins/catalog/plugin-release-first-seen-store'),
        import('../../plugins/catalog/plugin-update-review-notices'),
        loadMarketplaceServices
      ])
        .then(
          ([
            { PluginAutoUpdater },
            { PluginReleaseFirstSeenStore },
            { PluginUpdateReviewNotices },
            marketplaceServices
          ]) => {
            if (!marketplaceServices) {
              throw new Error('Plugin marketplace installer is not initialized')
            }
            const { marketplace, installer } = marketplaceServices
            const updater = new PluginAutoUpdater({
              pluginService,
              installer,
              firstSeen: new PluginReleaseFirstSeenStore(pluginsDataDir),
              isEnabled: () => {
                const settings = store.getSettings()
                return (
                  this.approvedRevision !== null &&
                  this.runningRevision === this.approvedRevision &&
                  pluginService.getCurrentDiscovery()?.enablementRevision ===
                    this.runningRevision &&
                  isPluginSystemEffectivelyEnabled(settings) &&
                  isPluginAutoUpdateOn(settings)
                )
              },
              refreshCatalogs: () => marketplace.refreshAll(),
              refreshKillList: () => core.pluginKillListService?.refresh() ?? Promise.resolve(),
              approve: (pluginKey, reviewedFingerprint) =>
                applyPluginConsent({
                  store,
                  pluginService,
                  pluginKey,
                  reviewedFingerprint,
                  decision: 'approve'
                }),
              onChanged: (autoUpdate, updatedNow) => {
                const updated = Object.entries(updatedNow).map(([pluginKey, version]) => ({
                  pluginKey,
                  version,
                  name: pluginService.findValidPlugin(pluginKey)?.manifest.name ?? pluginKey
                }))
                for (const window of BrowserWindow.getAllWindows()) {
                  if (!window.isDestroyed()) {
                    window.webContents.send('plugins:autoUpdateChanged', {
                      state: autoUpdate,
                      updated
                    })
                  }
                }
              }
            })
            const reviewNotices = new PluginUpdateReviewNotices({
              pluginsDataDir,
              getHeld: () => updater.getHeldForReview(),
              findName: (pluginKey) =>
                pluginService.findValidPlugin(pluginKey)?.manifest.name ?? null,
              isKillListed: (pluginKey) => Boolean(getPluginBlock(pluginKey))
            })
            if (this.disposed) {
              updater.dispose()
            }
            this.updater = updater
            this.reviewNotices = reviewNotices
            return updater
          }
        )
        .catch((error: unknown) => {
          if (this.pending === pending) {
            this.pending = null
          }
          throw error
        })
      this.pending = pending
    }
    return this.pending
  }
}
