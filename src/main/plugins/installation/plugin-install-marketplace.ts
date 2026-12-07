import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  isQualifiedPluginKey,
  type PluginManifest
} from '../../../shared/plugins/manifest/plugin-manifest'
import {
  PLUGIN_COMMIT_PATTERN,
  pluginInstallSourceSchema
} from '../../../shared/plugins/installation/plugin-install-lockfile'
import type { PluginCatalogRelease } from '../../../shared/plugins/catalog/plugin-catalog-release'
import { readPluginLockfile } from './plugin-install-lockfile-store'
import { serializePluginMutation } from './plugin-mutation-queue'
import { installStagedPluginTree, type PluginInstallResult } from './plugin-install-staging'
import { checkoutPluginGitSource } from './plugin-git-repository'
import type { PluginPublicationGuard } from './plugin-install-publication'
import { pluginCatalogTakeoverError, type RegisteredCatalogs } from './plugin-catalog-install-guard'

export async function installPluginFromMarketplace(input: {
  pluginsDir: string
  hostVersion: string
  expectedPluginKey: string
  expectedResolvedCommit: string
  marketplace: { url: string; ref: string; resolvedCommit: string }
  /** Every configured catalog, so the takeover guard resolves the install's own catalog. */
  registeredCatalogs: RegisteredCatalogs
  plugin: { url: string; ref: string; path?: string }
  release?: PluginCatalogRelease
  /** Whether Orca's official catalog lists this release as an official plugin; stored with the record. */
  officialListing: boolean
  blockedPluginReason?: (pluginKey: string) => string | null
  manifestError?: (manifest: PluginManifest) => string | null
  withPublication?: PluginPublicationGuard
  /** Only replace an install from this marketplace; set by auto-update so Remove wins a race. */
  requireInstalled?: boolean
  requireMissing?: boolean
  expectedInstalledContentHash?: string
}): Promise<PluginInstallResult> {
  const source = pluginInstallSourceSchema.parse({
    kind: 'marketplace',
    marketplace: input.marketplace,
    plugin: input.plugin
  })
  if (!isQualifiedPluginKey(input.expectedPluginKey)) {
    return { ok: false, error: 'invalid marketplace plugin identity' }
  }
  if (!PLUGIN_COMMIT_PATTERN.test(input.expectedResolvedCommit)) {
    return { ok: false, error: 'invalid previewed plugin commit' }
  }
  return serializePluginMutation(input.pluginsDir, async () => {
    const entry = (await readPluginLockfile(input.pluginsDir)).plugins[input.expectedPluginKey]
    if (input.requireMissing && entry) {
      return { ok: false, error: 'plugin is already installed' }
    }
    if (
      input.expectedInstalledContentHash &&
      input.expectedInstalledContentHash !== entry?.contentHash
    ) {
      return { ok: false, error: 'plugin changed before its required release installed' }
    }
    // Why only the kind: the takeover guard below admits nothing but the install's own catalog.
    if (input.requireInstalled && entry?.source.kind !== 'marketplace') {
      return { ok: false, error: 'plugin was removed before its update installed' }
    }
    // Why: a second catalog listing the same id must never take over an install silently.
    const takeoverError = pluginCatalogTakeoverError(
      input.expectedPluginKey,
      entry?.source,
      input.marketplace,
      input.registeredCatalogs
    )
    if (takeoverError) {
      return { ok: false, error: takeoverError }
    }
    const stagingDir = await mkdtemp(join(tmpdir(), 'orca-plugin-marketplace-install-'))
    try {
      const resolvedCommit = await checkoutPluginGitSource({
        url: input.plugin.url,
        ref: input.release?.commit ?? input.plugin.ref,
        ...(input.plugin.path ? { path: input.plugin.path } : {}),
        destination: stagingDir,
        workingDirectory: tmpdir()
      })
      if (resolvedCommit !== input.expectedResolvedCommit) {
        return { ok: false, error: 'plugin source changed after preview; review the update again' }
      }
      return await installStagedPluginTree({
        pluginsDir: input.pluginsDir,
        stagingDir,
        hostVersion: input.hostVersion,
        source,
        resolvedCommit,
        identity: { pluginKey: input.expectedPluginKey },
        ...(input.release ? { release: input.release } : {}),
        officialListing: input.officialListing,
        blockedPluginReason: input.blockedPluginReason,
        manifestError: input.manifestError,
        withPublication: (publish, staged) =>
          input.withPublication?.(publish, entry, staged) ?? publish()
      })
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    } finally {
      await rm(stagingDir, { recursive: true, force: true })
    }
  })
}
