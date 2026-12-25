import {
  pluginUpdateAccessGrowth,
  pluginUpdateGrowsAccess,
  type PluginUpdateAccessGrowth,
  type PluginVmRecipeIdentities
} from '../../../shared/plugins/approval/plugin-update-access-growth'
import { readPluginVmRecipeIdentities } from '../contributions/plugin-vm-recipe-identities'
import {
  livePluginActivationState,
  type PluginPolicySource
} from '../activation/plugin-activation-policy'
import type {
  PluginMarketplaceInstallPreview,
  PluginMarketplaceInstallResult
} from './plugin-marketplace-installer'
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'
import { enableIfDataPlugin } from './plugin-one-click-enable'

/** The installed plugin an update would replace, when it is running under a user approval. */
export function readApprovedPredecessor(
  source: PluginPolicySource,
  plugin: ValidDiscoveredPlugin | null
): ValidDiscoveredPlugin | null {
  // Why dev excluded: a development folder shadows the install, so its approval is not the install's.
  if (!plugin || plugin.isDev || livePluginActivationState(source, plugin) !== 'approved') {
    return null
  }
  return plugin
}

/** What a previewed update asks for beyond the installed plugin. */
export async function readPreviewAccessGrowth(
  installed: ValidDiscoveredPlugin,
  preview: Pick<PluginMarketplaceInstallPreview, 'manifest' | 'vmRecipeIdentities'>
): Promise<PluginUpdateAccessGrowth> {
  return pluginUpdateAccessGrowth(installed.manifest, preview.manifest, {
    installed: await readPluginVmRecipeIdentities(installed.rootDir, installed.manifest),
    next: preview.vmRecipeIdentities ?? null
  })
}

/** What an update review may show as additions: only over an approved install, and with the
 *  approved fingerprint it compared against. Null means the review must show every grant. */
export async function readUpdatePreviewComparison(
  source: PluginPolicySource,
  installed: ValidDiscoveredPlugin | null,
  preview: Pick<PluginMarketplaceInstallPreview, 'manifest' | 'vmRecipeIdentities'>
): Promise<{ accessGrowth: PluginUpdateAccessGrowth; accessGrowthBaseline: string } | null> {
  // Why approved only: additions over a version nobody approved would hide grants it already declares.
  const predecessor = readApprovedPredecessor(source, installed)
  if (!predecessor) {
    return null
  }
  return {
    accessGrowth: await readPreviewAccessGrowth(predecessor, preview),
    accessGrowthBaseline: predecessor.consentFingerprint
  }
}

/**
 * Trust once per access level: an update from the same repository that asks for nothing new keeps
 * the approval of the version it replaces, code changes included. Returns whether it was carried.
 */
async function carryPluginApprovalAcrossUpdate(input: {
  previous: ValidDiscoveredPlugin | null
  /** Read before the install, which may replace the previous version's files. */
  previousVmRecipes: PluginVmRecipeIdentities
  installedFingerprint: string
  findValidPlugin: (pluginKey: string) => ValidDiscoveredPlugin | null
  isDisabled: (pluginKey: string) => boolean
  approve: (pluginKey: string, reviewedFingerprint: string) => Promise<void>
}): Promise<boolean> {
  const { previous } = input
  if (!previous) {
    return false
  }
  const next = input.findValidPlugin(previous.pluginKey)
  if (!next || next.isDev || next.consentFingerprint !== input.installedFingerprint) {
    return false
  }
  if (next.consentFingerprint === previous.consentFingerprint) {
    return true
  }
  const vmRecipes = {
    installed: input.previousVmRecipes,
    next: await readPluginVmRecipeIdentities(next.rootDir, next.manifest)
  }
  if (
    pluginUpdateGrowsAccess(pluginUpdateAccessGrowth(previous.manifest, next.manifest, vmRecipes))
  ) {
    return false
  }
  // Why recheck after the waits: approving re-enables, and the user may have disabled it meanwhile.
  if (input.isDisabled(next.pluginKey)) {
    return false
  }
  try {
    await input.approve(next.pluginKey, next.consentFingerprint)
    return true
  } catch (error) {
    // Why not thrown: the update installed; it simply waits for review like a first install.
    console.warn(`[plugins] kept ${next.pluginKey} for review after update:`, error)
    return false
  }
}

type InstallingPluginService = {
  readonly options: PluginPolicySource
  findValidPlugin: (pluginKey: string) => ValidDiscoveredPlugin | null
  refresh: () => Promise<void>
}

export type PluginCatalogInstallOutcome = PluginMarketplaceInstallResult & {
  needsReview?: boolean
  /** The approved version this install replaced, read just before it; a reviewed diff is only
   *  valid over this one. Null when nothing approved was replaced. */
  replacedApprovedFingerprint?: string | null
}

/** Installs a catalog release and settles its approval: kept across a same-access update, granted
 *  for a content-only one-click install, else left for review. Shared by Update and auto-update. */
export async function installCatalogReleaseWithApproval(input: {
  pluginKey: string
  pluginService: InstallingPluginService
  install: () => Promise<PluginMarketplaceInstallResult>
  approve: (pluginKey: string, reviewedFingerprint: string) => Promise<void>
  /** One-click consent for a content-only plugin; the preview's fingerprint when known. */
  enableIfData?: { expectedFingerprint?: string }
}): Promise<PluginCatalogInstallOutcome> {
  const { pluginService } = input
  // Why read first: the install replaces the version whose approval an update may keep.
  const readBeforeInstall = readApprovedPredecessor(
    pluginService.options,
    pluginService.findValidPlugin(input.pluginKey)
  )
  const previousVmRecipes = readBeforeInstall
    ? await readPluginVmRecipeIdentities(readBeforeInstall.rootDir, readBeforeInstall.manifest)
    : null
  const result = await input.install()
  if (!result.ok) {
    return result
  }
  // Why the install's own read: another install of this key may have replaced it while this one queued.
  const predecessor =
    readBeforeInstall && result.replacedContentHash === readBeforeInstall.contentHash
      ? readApprovedPredecessor(pluginService.options, readBeforeInstall)
      : null
  const landed = { ...result, replacedApprovedFingerprint: predecessor?.consentFingerprint ?? null }
  await pluginService.refresh()
  // Why main decides: a repository move must reach review even if the renderer skipped its flag.
  if (result.repositoryMoved) {
    return { ...landed, needsReview: true }
  }
  const findValidPlugin = (key: string): ValidDiscoveredPlugin | null =>
    pluginService.findValidPlugin(key)
  if (
    await carryPluginApprovalAcrossUpdate({
      previous: predecessor,
      previousVmRecipes,
      installedFingerprint: result.consentFingerprint,
      findValidPlugin,
      isDisabled: (key) => pluginService.options.getDisabledPlugins().includes(key),
      approve: input.approve
    })
  ) {
    return { ...landed, needsReview: false }
  }
  if (!input.enableIfData) {
    // Why the earlier read: an update of an approved plugin waits for review even when the version it compared is gone.
    return readBeforeInstall ? { ...landed, needsReview: true } : landed
  }
  const { expectedFingerprint } = input.enableIfData
  const { needsReview } = await enableIfDataPlugin({
    pluginKey: result.pluginKey,
    installedFingerprint: result.consentFingerprint,
    ...(expectedFingerprint ? { expectedFingerprint } : {}),
    findValidPlugin,
    approve: input.approve
  })
  return { ...landed, needsReview }
}
