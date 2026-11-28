import {
  installCatalogReleaseWithApproval,
  readPreviewAccessGrowth
} from '../../plugins/catalog/plugin-update-approval'
import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { PLUGIN_COMMIT_PATTERN } from '../../../shared/plugins/installation/plugin-install-lockfile'
import { isQualifiedPluginKey } from '../../../shared/plugins/frames/plugin-tab-key'
import { pluginMarketplaceGitSourceSchema } from '../../../shared/plugins/catalog/plugin-marketplace'
import type { PluginMarketplaceInstaller } from '../../plugins/catalog/plugin-marketplace-installer'
import type { PluginMarketplaceService } from '../../plugins/catalog/plugin-marketplace-service'
import { PLUGIN_MARKETPLACE_SOURCE_ID_PATTERN } from '../../plugins/catalog/plugin-marketplace-store'
import type { PluginService } from '../../plugins/plugin-service'
import {
  PLUGIN_AUTO_UPDATE_INTERVAL_MS,
  type PluginAutoUpdater
} from '../../plugins/catalog/plugin-auto-updater'
import { createStaleMarketplaceRefresh } from '../../plugins/catalog/plugin-marketplace-stale-refresh'
import type { PluginInstallStatsService } from '../../plugins/catalog/plugin-install-stats-service'
import type { PluginUpdateReviewNotices } from '../../plugins/catalog/plugin-update-review-notices'
import type { PluginAutoUpdateState } from '../../../shared/plugins/catalog/plugin-update-policy'
import { rendererDocumentLifetime } from '../../window/renderer-document-lifetime'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { pluginFileTypeSchema } from '../../../shared/plugins/contributions/plugin-file-type'
import { findPluginFileTypeSuggestion } from '../../plugins/catalog/plugin-file-type-suggestion'
import { refreshInstalledPluginCatalog } from '../../plugins/catalog/plugin-marketplace-shared-refresh'

export type PluginMarketplaceHandlerServices = {
  marketplace: PluginMarketplaceService
  installer: PluginMarketplaceInstaller
  autoUpdater?: Pick<PluginAutoUpdater, 'getState'>
  reviewNotices?: Pick<PluginUpdateReviewNotices, 'take' | 'settle'>
  installStats?: Pick<PluginInstallStatsService, 'getInstallCounts'>
}

/** The consent write path (applyPluginConsent), bound to the store by the caller. */
export type PluginApproveConsent = (pluginKey: string, reviewedFingerprint: string) => Promise<void>

const sourceIdSchema = lazyZodSchema(() => z.string().regex(PLUGIN_MARKETPLACE_SOURCE_ID_PATTERN))
const removeMarketplaceSchema = lazyZodSchema(() => z.strictObject({ sourceId: sourceIdSchema }))
/** The catalog browser waits (bounded) for fresh listings; other readers take the cached ones. */
const listMarketplaceSchema = lazyZodSchema(() =>
  z.strictObject({ waitForRefresh: z.literal(true).optional() }).default({})
)
const refreshMarketplaceSchema = lazyZodSchema(() =>
  z.strictObject({ sourceId: sourceIdSchema.optional() })
)
const marketplacePluginSchema = lazyZodSchema(() =>
  z.strictObject({
    marketplaceSourceId: sourceIdSchema,
    pluginKey: z.string().refine(isQualifiedPluginKey, 'invalid qualified plugin key')
  })
)
const installMarketplacePluginSchema = lazyZodSchema(() =>
  marketplacePluginSchema.extend({
    marketplaceCommit: z.string().regex(PLUGIN_COMMIT_PATTERN),
    resolvedCommit: z.string().regex(PLUGIN_COMMIT_PATTERN),
    /** Ask main to approve in the same step if the installed plugin is content only. */
    enableIfData: z.literal(true).optional(),
    /** The preview's consentFingerprint: one-click approves only these exact bytes. */
    expectedFingerprint: z.string().min(1).max(256).optional(),
    /** The page was opened from an `orca://plugins/...` link; only labels install telemetry. */
    fromInstallLink: z.literal(true).optional()
  })
)
const installedPluginSchema = lazyZodSchema(() =>
  z.strictObject({
    pluginKey: z.string().refine(isQualifiedPluginKey, 'invalid qualified plugin key')
  })
)
const settleUpdateReviewNoticesSchema = lazyZodSchema(() =>
  z.strictObject({
    shown: z.boolean(),
    notices: z
      .array(
        z.strictObject({
          pluginKey: z.string().max(256),
          offerId: z.number().int().positive()
        })
      )
      .max(500)
  })
)

const STALE_CATALOG_LIST_WAIT_MS = 8_000

export function registerPluginMarketplaceHandlers(
  pluginService: PluginService,
  services: PluginMarketplaceHandlerServices,
  getSettings: () => GlobalSettings,
  approveConsent: PluginApproveConsent,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  // Why cached only: this runs on every file open, which must never wait on a catalog fetch.
  ipc.handle('plugins:suggestForFileType', async (_event, fileType: unknown, purpose: unknown) => {
    const parsed = pluginFileTypeSchema.safeParse(fileType)
    if (!parsed.success) {
      return null
    }
    return findPluginFileTypeSuggestion({
      fileType: parsed.data,
      purpose: purpose === 'editor' ? 'editor' : 'open',
      settings: getSettings(),
      listings: await services.marketplace.listCachedPlugins(),
      installed: pluginService.getDiscovered()
    })
  })
  const refreshStaleCatalogs = createStaleMarketplaceRefresh(services.marketplace)
  // Startup defers the official seed; a marketplace view must not wait for that timer.
  const ensureOfficialSeed = async (waitForRefresh: boolean): Promise<void> => {
    if (getSettings().pluginSystemEnabled !== true) {
      return
    }
    void services.marketplace.seedOfficialSource().catch(() => undefined)
    void services.marketplace.seedCommunitySource().catch(() => undefined)
    // Why: browsing a catalog is what keeps it current when nothing is installed from one.
    const refresh = refreshStaleCatalogs(PLUGIN_AUTO_UPDATE_INTERVAL_MS).catch(() => undefined)
    // Why: theme and language reads must not wait on a refresh of some other stale source.
    if (
      !waitForRefresh &&
      (await services.marketplace.listSources()).every(({ marketplace }) => marketplace)
    ) {
      return
    }
    // Why bounded: a source with nothing cached shows its fresh listing when the fetch is quick.
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([
      refresh,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, STALE_CATALOG_LIST_WAIT_MS)
      })
    ])
    clearTimeout(timer)
  }
  ipc.handle('plugins:listMarketplaces', async (_event, args: unknown) => {
    await ensureOfficialSeed(listMarketplaceSchema.parse(args).waitForRefresh === true)
    return services.marketplace.listSources()
  })
  ipc.handle('plugins:addMarketplace', async (_event, args: unknown) => {
    const source = pluginMarketplaceGitSourceSchema.parse(args)
    return services.marketplace.addSource(source)
  })
  ipc.handle('plugins:removeMarketplace', async (_event, args: unknown) => {
    const { sourceId } = removeMarketplaceSchema.parse(args)
    await services.marketplace.removeSource(sourceId)
    return services.marketplace.listSources()
  })
  ipc.handle('plugins:refreshMarketplaces', async (_event, args: unknown) => {
    const { sourceId } = refreshMarketplaceSchema.parse(args ?? {})
    return sourceId
      ? [await services.marketplace.refreshSource(sourceId)]
      : services.marketplace.refreshAll()
  })
  ipc.handle('plugins:listMarketplacePlugins', async (_event, args: unknown) => {
    await ensureOfficialSeed(listMarketplaceSchema.parse(args).waitForRefresh === true)
    return services.marketplace.listPlugins()
  })
  ipc.handle('plugins:previewMarketplacePlugin', async (_event, args: unknown) => {
    const parsed = marketplacePluginSchema.parse(args)
    return services.installer.preview(parsed.marketplaceSourceId, parsed.pluginKey)
  })
  ipc.handle('plugins:installMarketplacePlugin', async (_event, args: unknown) => {
    const { enableIfData, expectedFingerprint, fromInstallLink, ...identity } =
      installMarketplacePluginSchema.parse(args)
    return installCatalogReleaseWithApproval({
      pluginKey: identity.pluginKey,
      pluginService,
      install: () =>
        services.installer.install(identity, {
          trigger: fromInstallLink ? 'deep_link' : 'catalog'
        }),
      approve: approveConsent,
      ...(enableIfData ? { enableIfData: { expectedFingerprint } } : {})
    })
  })
  ipc.handle('plugins:previewMarketplaceUpdate', async (_event, args: unknown) => {
    const { pluginKey } = installedPluginSchema.parse(args)
    // Why refresh: the review is the user checking for updates, so a stale cached catalog would
    // offer the installed version back ("2.3.1 → 2.3.1, already installed").
    await refreshInstalledPluginCatalog(services, pluginKey)
    const preview = await services.installer.previewInstalledUpdate(pluginKey)
    const installed = pluginService.findValidPlugin(pluginKey)
    if (!installed) {
      return preview
    }
    return { ...preview, accessGrowth: await readPreviewAccessGrowth(installed, preview) }
  })
  ipc.handle(
    'plugins:getAutoUpdateState',
    (): PluginAutoUpdateState =>
      services.autoUpdater?.getState() ?? { updated: {}, needsReview: {} }
  )
  ipc.handle(
    'plugins:settleUpdateReviewNotices',
    (event, args: unknown): Promise<void> =>
      services.reviewNotices?.settle(
        event.sender.id,
        rendererDocumentLifetime(event.sender),
        settleUpdateReviewNoticesSchema.parse(args)
      ) ?? Promise.resolve()
  )
  // Why never rejects: counts are decoration; a failure just hides them.
  ipc.handle(
    'plugins:getInstallCounts',
    (): Promise<Record<string, number>> =>
      services.installStats?.getInstallCounts().catch(() => ({})) ?? Promise.resolve({})
  )
  ipc.handle('plugins:getRollbackVersion', (_event, args: unknown) => {
    const { pluginKey } = installedPluginSchema.parse(args)
    return services.installer.rollbackVersion(pluginKey)
  })
  ipc.handle('plugins:rollbackMarketplacePlugin', async (_event, args: unknown) => {
    const { pluginKey } = installedPluginSchema.parse(args)
    await pluginService.deactivatePlugin(pluginKey)
    const result = await services.installer.rollback(pluginKey)
    if (result.ok) {
      await pluginService.refresh()
    }
    return result
  })
}
