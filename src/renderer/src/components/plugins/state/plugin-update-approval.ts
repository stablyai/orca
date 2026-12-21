// @protected-copy
import { toast } from 'sonner'
import type { PluginMarketplaceHostInstallPreview } from '../../../../../preload/api/plugins/plugin-host-api'
import {
  satisfiesOrcaEngineRange,
  type PluginManifest
} from '../../../../../shared/plugins/manifest/plugin-manifest'
import { translate } from '@/i18n/i18n'

/** An update as the review and the toast show it: the preview and the installed manifest its
 *  lines are named from. Read together so "Approve & update" never precedes what it approves. */
export type LoadedUpdate = {
  preview: PluginMarketplaceHostInstallPreview
  installedManifest: PluginManifest | null
}

/** Reads one held update; rejects when its preview can't be read. */
export async function loadUpdate(pluginKey: string): Promise<LoadedUpdate> {
  const [preview, installedManifest] = await Promise.all([
    window.api.plugins.previewMarketplaceUpdate({ pluginKey }),
    // Why null on failure: editor lines then stay generic instead of blocking the review.
    window.api.plugins.getInstalledManifest({ pluginKey }).catch((cause: unknown) => {
      console.warn('[plugins] installed manifest read failed:', cause)
      return null
    })
  ])
  return { preview, installedManifest }
}

/** The update's minimum Orca when this Orca can't run it; null when it can or either is unknown. */
export function requiredNewerOrca(
  preview: PluginMarketplaceHostInstallPreview,
  orcaVersion: string | null | undefined
): string | null {
  const range = preview.manifest.engines?.orca
  if (!range || !orcaVersion || satisfiesOrcaEngineRange(orcaVersion, range)) {
    return null
  }
  return range.replace(/^>=/, '')
}

/** One update to install. `reviewed`: the user approved what it adds, so approve its fingerprint. */
export type UpdateToInstall = {
  preview: PluginMarketplaceHostInstallPreview
  name: string
  reviewed: boolean
}

/**
 * `approved`: landed, and a reviewed one is approved. `held`: landed, but its bytes differ from the
 * reviewed ones, so it waits for review on the plugin's page. `failed`: nothing changed.
 */
export type UpdateResult = 'approved' | 'held' | 'failed'

async function installOne({ preview, reviewed }: UpdateToInstall): Promise<UpdateResult> {
  try {
    const result = await window.api.plugins.installMarketplacePlugin({
      marketplaceSourceId: preview.marketplaceSourceId,
      marketplaceCommit: preview.marketplaceCommit,
      pluginKey: preview.pluginKey,
      resolvedCommit: preview.resolvedCommit
    })
    if (!result.ok) {
      return 'failed'
    }
    if (!reviewed) {
      return 'approved'
    }
    // Why only on a match: other bytes than the reviewed ones must be reviewed again.
    if (result.consentFingerprint !== preview.consentFingerprint) {
      return 'held'
    }
    await window.api.plugins.consent({
      pluginKey: preview.pluginKey,
      reviewedFingerprint: preview.consentFingerprint,
      decision: 'approve'
    })
    return 'approved'
  } catch (cause) {
    console.warn('[plugins] update failed:', cause)
    return 'failed'
  }
}

/**
 * Installs updates one by one and tells the user what landed. Why sequential: each install
 * re-reads the plugin list, and parallel installs race that refresh.
 */
export async function installUpdates(
  updates: readonly UpdateToInstall[]
): Promise<Record<UpdateResult, UpdateToInstall[]>> {
  const results: Record<UpdateResult, UpdateToInstall[]> = { approved: [], held: [], failed: [] }
  for (const update of updates) {
    results[await installOne(update)].push(update)
  }
  announceInstalled(results.approved, results.held)
  return results
}

function announcePluginUpdated(name: string, version: string): void {
  toast.success(
    translate('auto.store.pluginAutoUpdates.one', '{{value0}} updated to {{value1}}', {
      value0: name,
      value1: version
    })
  )
}

export function announceGitUpdate(
  name: string,
  result: { version: string; needsReview?: boolean }
): void {
  if (result.needsReview) {
    toast.info(
      translate(
        'plugins.gitUpdateReview.installedNeedsReview',
        'Update installed. Review the plugin in Settings → Plugins.'
      )
    )
  } else {
    announcePluginUpdated(name, result.version)
  }
}

function announceInstalled(
  approved: readonly UpdateToInstall[],
  held: readonly UpdateToInstall[]
): void {
  const [one] = approved
  if (approved.length === 1 && one) {
    announcePluginUpdated(one.name, one.preview.manifest.version)
  } else if (approved.length > 1) {
    toast.success(
      translate('auto.store.pluginAutoUpdates.many', '{{value0}} plugins updated', {
        value0: approved.length
      })
    )
  }
  for (const { name } of held) {
    // Why say so: the bytes changed after the review, so its approval doesn't apply.
    toast.warning(
      translate(
        'auto.components.settings.PluginUpdateReviewToast.held',
        '{{value0}} changed after you reviewed it, so it waits for your review in Settings → Plugins.',
        { value0: name }
      )
    )
  }
}
