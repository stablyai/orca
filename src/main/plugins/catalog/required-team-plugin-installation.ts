import { isDeepStrictEqual } from 'node:util'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS as flags } from '../../../shared/orca-profiles/orca-cloud-team-policy'
import { marketplaceSourceId } from './plugin-marketplace-store'
import type { PluginMarketplaceInstaller } from './plugin-marketplace-installer'
import type { PluginMarketplaceService } from './plugin-marketplace-service'
import type { PluginService } from '../plugin-service'
import {
  getActiveTeamCapabilities,
  getActiveTeamProfileScope
} from '../../orca-profiles/cloud-auth/active-team-capabilities'
import {
  getRequiredTeamPlugins,
  isCompliantTeamPluginInstall
} from '../installation/plugin-team-install-policy'
import { installCatalogReleaseWithApproval } from './plugin-update-approval'
import { marketplaceInstallOf } from './plugin-marketplace-install-origin'
import { installedCatalogSource } from '../../../shared/plugins/catalog/plugin-installed-catalog'
import type { PluginLockEntry } from '../../../shared/plugins/installation/plugin-install-lockfile'

export type ApproveRequiredPlugin = (
  pluginKey: string,
  fingerprint: string,
  stillRequired: () => boolean
) => Promise<void>

export async function installRequiredTeamPlugins(
  marketplace: PluginMarketplaceService,
  installer: PluginMarketplaceInstaller,
  plugins: PluginService,
  refreshStaleCatalogs: () => Promise<void>,
  approve: ApproveRequiredPlugin,
  stillAllowed: () => boolean
): Promise<string[]> {
  const capabilities = getActiveTeamCapabilities()
  const policy = capabilities?.teamPolicy
  const required = getRequiredTeamPlugins()
  if (!policy || !required?.length) {
    return []
  }
  const scope = getActiveTeamProfileScope()
  const stillRequired = (pluginKey: string): boolean => {
    const current = getActiveTeamCapabilities()
    return Boolean(
      stillAllowed() &&
      getRequiredTeamPlugins()?.includes(pluginKey) &&
      isDeepStrictEqual(current?.teamPolicy?.orgIds, policy.orgIds) &&
      isDeepStrictEqual(current?.teamPolicy?.internalCatalogs, policy.internalCatalogs) &&
      isDeepStrictEqual(current?.teamPolicy?.requiredPluginRules, policy.requiredPluginRules) &&
      current?.flags[flags.officialPlugins] === capabilities?.flags[flags.officialPlugins] &&
      current?.flags[flags.communityPlugins] === capabilities?.flags[flags.communityPlugins] &&
      current?.flags[flags.allowMemberSources] === capabilities?.flags[flags.allowMemberSources] &&
      isDeepStrictEqual(getActiveTeamProfileScope(), scope)
    )
  }
  const lock = await installer.readInstallLockfile()
  const needsInstall = required.filter((pluginKey) => {
    const entry = lock.plugins[pluginKey]
    return !entry || !isCompliantTeamPluginInstall(entry)
  })
  if (!needsInstall.some(stillRequired)) {
    return []
  }
  const keys = new Set(needsInstall)
  let listings = await marketplace.listCachedPlugins(keys)
  const listedKeys = new Set(listings.map(({ pluginKey }) => pluginKey))
  if (needsInstall.some((key) => !listedKeys.has(key))) {
    if (!stillAllowed()) {
      return []
    }
    await Promise.allSettled([marketplace.seedOfficialSource(), marketplace.seedCommunitySource()])
    if (!stillAllowed()) {
      return []
    }
    await refreshStaleCatalogs()
    if (!stillAllowed()) {
      return []
    }
    listings = await marketplace.listCachedPlugins(keys)
  }
  const internalIds = new Set(policy.internalCatalogs?.map(marketplaceSourceId))
  const keepsCatalog = async (prior: PluginLockEntry, sourceId: string): Promise<boolean> => {
    const installed = marketplaceInstallOf(prior)
    // Why the id first: listSources waits on the catalog seeds, which this cache-only pass avoids.
    return (
      installed !== null &&
      (installed.sourceId === sourceId ||
        installedCatalogSource(installed.marketplace, await marketplace.listSources())?.id ===
          sourceId)
    )
  }
  const failures: string[] = []
  for (const pluginKey of needsInstall) {
    if (!stillRequired(pluginKey)) {
      continue
    }
    const matches = listings.filter((listing) => listing.pluginKey === pluginKey)
    const internalMatches = matches.filter((entry) => internalIds.has(entry.marketplaceSourceId))
    const listing =
      internalMatches.length > 0
        ? internalMatches.length === 1
          ? internalMatches[0]
          : undefined
        : (matches.find((entry) => entry.official) ??
          (matches.length === 1 ? matches[0] : undefined))
    const prior = lock.plugins[pluginKey]
    // A changed catalog must not silently take over an existing install.
    if (!listing || (prior && !(await keepsCatalog(prior, listing.marketplaceSourceId)))) {
      failures.push(pluginKey)
      continue
    }
    const allowed = (): boolean => stillRequired(pluginKey)
    try {
      // Catalog v2 already pins the commit. The installer still checks the tree and release.
      const preview = listing.release
        ? { ...listing, resolvedCommit: listing.release.commit }
        : await installer.preview(listing.marketplaceSourceId, pluginKey, allowed)
      if (!allowed()) {
        continue
      }
      const result = await installCatalogReleaseWithApproval({
        pluginKey,
        pluginService: plugins,
        approve: (key, fingerprint) => approve(key, fingerprint, allowed),
        enableIfData: {},
        install: async () => {
          if (!allowed()) {
            return { ok: false, error: 'Team plugin policy changed during installation' }
          }
          return installer.install(preview, {
            ...(prior
              ? { requireInstalled: true, expectedInstalledContentHash: prior.contentHash }
              : { requireMissing: true }),
            stillAllowed: allowed
          })
        }
      })
      if (!result.ok) {
        failures.push(pluginKey)
        console.warn(`[plugins] could not install required plugin ${pluginKey}:`, result.error)
      }
    } catch (error) {
      failures.push(pluginKey)
      console.warn(`[plugins] could not install required plugin ${pluginKey}:`, error)
    }
  }
  if (failures.length === 0 || !stillAllowed()) {
    return []
  }
  const current = await installer.readInstallLockfile()
  return failures.filter((key) => {
    const installed = current.plugins[key]
    return stillRequired(key) && (!installed || !isCompliantTeamPluginInstall(installed))
  })
}
