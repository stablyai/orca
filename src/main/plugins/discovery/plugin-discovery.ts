import { createHash } from 'node:crypto'
import { readdir, realpath } from 'node:fs/promises'
import type { Dirent } from 'node:fs'
import { join } from 'node:path'
import {
  PLUGIN_CONTENT_HASH_PATTERN,
  type PluginLockEntry
} from '../../../shared/plugins/installation/plugin-install-lockfile'
import {
  PLUGIN_MANIFEST_FILENAME,
  parseHostPluginManifest,
  parsePluginManifest,
  qualifiedPluginKey,
  type PluginManifest
} from '../../../shared/plugins/manifest/plugin-manifest'
import { isQualifiedPluginKey } from '../../../shared/plugins/frames/plugin-tab-key'
import { satisfiesOrcaEngineRange } from '../../../shared/plugins/manifest/plugin-manifest-engine-range'
import {
  localPluginPublisher,
  withPluginPublisher
} from '../../../shared/plugins/installation/plugin-publisher-derivation'
import { splitQualifiedPluginKey } from '../../../shared/plugins/catalog/plugin-marketplace'
import { pluginManifestCompatibilityError } from '../../../shared/plugins/manifest/plugin-manifest-compatibility'
import {
  fingerprintPluginConsent,
  hasDeclarativePluginContributions,
  requiresPluginContentApproval
} from '../../../shared/plugins/approval/plugin-consent-fingerprint'
import { errorMessage } from '../../../shared/errors/error-message'
import { validateDeclaredPluginArtifacts } from '../artifacts/plugin-artifact-validation'
import { validatePluginFontArtifacts } from '../media/plugin-font-files'
import { readPluginManifestText } from '../artifacts/plugin-manifest-file'
import { readPluginCurrentPointer } from '../installation/plugin-current-pointer'
import { readPluginLockfile } from '../installation/plugin-install-lockfile-store'
import { hashPluginTree } from '../artifacts/plugin-content-hash'
import { hashDeclarativePluginContent } from '../artifacts/plugin-declarative-content-integrity'
import { recordPluginDevManifest } from '../development/plugin-dev-nested-worktrees'
import { pluginDevChangeCount } from '../development/plugin-dev-revision'
import {
  getRequiredTeamPlugins,
  teamAllowsMemberPluginSource
} from '../installation/plugin-team-install-policy'
import { logPluginManifestWarnings } from './plugin-manifest-warning-log'
import { validateManifestLinkRoutes } from '../contributions/plugin-link-route-suffix-policy'

const INSTALLED_PLUGIN_DISCOVERY_CONCURRENCY = 8

// Discovery reads manifests/declared paths only; immutable tree hashing stays lazy to bound startup cost.

export type ValidDiscoveredPlugin = {
  pluginKey: string
  rootDir: string
  /** `publisher` is always the derived one (the install directory's or the dev folder's). */
  manifest: PluginManifest
  /** Fingerprint of the capabilities and trusted-worker execution tier. */
  consentFingerprint: string
  /** Content identity included in consent for declarative packs (see hashDeclarativePluginContent). */
  consentContentHash?: string | null
  manifestDigest?: string
  /** Null for mutable dev trees. */
  contentHash: string | null
  /** Present for team requirements only and bound to the installed bytes. */
  teamPolicyInstall?: Pick<PluginLockEntry, 'pluginKey' | 'version' | 'source'>
  /** Dev worker plugins: hash of the working tree, so a save restarts the worker. */
  devRevision?: string | null
  /** Dev folders: the watcher's change count when this discovery read the folder. */
  devChangeCount?: number
  isDev: boolean
}

export type InvalidDiscoveredPlugin = {
  pluginKey?: string
  rootDir: string
  error: string
  devChangeCount?: number
  isDev: boolean
}

export type DiscoveredPlugin = ValidDiscoveredPlugin | InvalidDiscoveredPlugin

export function isInvalidDiscoveredPlugin(
  plugin: DiscoveredPlugin
): plugin is InvalidDiscoveredPlugin {
  return 'error' in plugin
}

export function getUserPluginsDir(userDataPath: string): string {
  return join(userDataPath, 'plugins')
}

export function getPluginsDataDir(userDataPath: string): string {
  return join(userDataPath, 'plugins-data')
}

async function readManifestDir(
  rootDir: string,
  hostVersion: string,
  isDev: boolean,
  /** Installed trees take it from their directory name; dev folders derive it. */
  installedPublisher?: string,
  installedContentHash?: string
): Promise<DiscoveredPlugin> {
  let rawText: string
  let manifestBytes: Buffer | undefined
  try {
    rawText = await readPluginManifestText(rootDir, (bytes) => {
      manifestBytes = bytes
    })
  } catch (error) {
    return {
      rootDir,
      error:
        error instanceof Error && error.message.includes('exceeds')
          ? error.message
          : `missing ${PLUGIN_MANIFEST_FILENAME}`,
      isDev
    }
  }
  let raw: unknown
  try {
    raw = JSON.parse(rawText)
  } catch (error) {
    return {
      rootDir,
      error: `invalid JSON in ${PLUGIN_MANIFEST_FILENAME}: ${errorMessage(error)}`,
      isDev
    }
  }
  // Why strict for dev trees: they are the author's working copy, so authoring errors belong there.
  const parsed = isDev ? parsePluginManifest(raw) : parseHostPluginManifest(raw)
  if (!parsed.ok) {
    const incompatible = pluginManifestCompatibilityError(raw, hostVersion)
    return { rootDir, error: incompatible ?? `invalid manifest: ${parsed.error}`, isDev }
  }
  const manifest = withPluginPublisher(
    parsed.manifest,
    installedPublisher ?? localPluginPublisher(parsed.manifest.publisher)
  )
  const pluginKey = qualifiedPluginKey(manifest)
  logPluginManifestWarnings(rootDir, pluginKey, parsed.warnings ?? [])
  const manifestPaths = isDev ? recordPluginDevManifest(rootDir, manifest) : undefined
  if (!satisfiesOrcaEngineRange(hostVersion, manifest.engines.orca)) {
    const error = `requires Orca ${manifest.engines.orca} (this is ${hostVersion})`
    return { pluginKey, rootDir, error, isDev }
  }
  const routePolicy = validateManifestLinkRoutes(manifest.contributes.linkRoutes)
  if (routePolicy) {
    return { pluginKey, rootDir, error: `invalid link route: ${routePolicy}`, isDev }
  }
  const artifacts = await validateDeclaredPluginArtifacts(rootDir, manifest, {
    allowCaseMismatch: !isDev
  })
  if (!artifacts.ok) {
    return { pluginKey, rootDir, error: `invalid declared artifact: ${artifacts.error}`, isDev }
  }
  // Why dev only: install already ran this on installed trees, which never change in place.
  const fonts = isDev ? await validatePluginFontArtifacts(rootDir, manifest) : { ok: true as const }
  if (!fonts.ok) {
    return { pluginKey, rootDir, error: `invalid declared artifact: ${fonts.error}`, isDev }
  }
  let consentContentIdentity: string | undefined
  if (installedContentHash && requiresPluginContentApproval(manifest)) {
    consentContentIdentity = installedContentHash
  }
  if (isDev && hasDeclarativePluginContributions(manifest)) {
    const reviewed = await hashDeclarativePluginContent(rootDir, manifest, true)
    if (!reviewed.ok) {
      return { pluginKey, rootDir, error: reviewed.error, isDev }
    }
    consentContentIdentity = reviewed.hash
  }
  let devRevision: string | null = null
  if (isDev && manifest.main) {
    const treeHash = await hashPluginTree(rootDir, { devFolder: true, manifestPaths })
    // Why not an error: an oversized tree still runs; only edit-triggered restarts are lost.
    devRevision = treeHash.ok ? treeHash.hash : null
  }
  return {
    pluginKey,
    rootDir,
    manifest,
    consentFingerprint: fingerprintPluginConsent(
      manifest,
      isDev
        ? await devFolderConsentIdentity(rootDir, consentContentIdentity)
        : consentContentIdentity
    ),
    ...(installedContentHash && !isDev && manifest.contributes.languagePacks.length && manifestBytes
      ? { manifestDigest: createHash('sha256').update(manifestBytes).digest('hex') }
      : {}),
    consentContentHash: consentContentIdentity ?? null,
    contentHash: null,
    ...(isDev && manifest.main ? { devRevision } : {}),
    isDev
  }
}

/** Why the folder: otherwise approving one dev folder approves any other claiming the same key. */
export async function devFolderConsentIdentity(
  rootDir: string,
  contentIdentity?: string
): Promise<string> {
  const folder = await realpath(rootDir).catch(() => rootDir)
  return `dev-folder:${folder}\0${contentIdentity ?? ''}`
}

async function readInstalledPlugin(
  pluginDir: string,
  dirName: string,
  hostVersion: string
): Promise<DiscoveredPlugin> {
  let contentHash: string
  try {
    contentHash = (await readPluginCurrentPointer(pluginDir)) ?? ''
  } catch {
    return {
      pluginKey: dirName,
      rootDir: pluginDir,
      error: 'missing current-version pointer',
      isDev: false
    }
  }
  // Pointers may name only sibling hash directories; reject paths escaping the plugin root.
  if (!PLUGIN_CONTENT_HASH_PATTERN.test(contentHash)) {
    return {
      pluginKey: dirName,
      rootDir: pluginDir,
      error: 'corrupt current-version pointer',
      isDev: false
    }
  }
  const versionDir = join(pluginDir, contentHash)
  const publisher = splitQualifiedPluginKey(dirName)?.publisher ?? ''
  const discovered = await readManifestDir(versionDir, hostVersion, false, publisher, contentHash)
  if (isInvalidDiscoveredPlugin(discovered)) {
    return { ...discovered, pluginKey: dirName }
  }
  // Install directory names own uninstall identity; mismatched manifests could duplicate ownership.
  if (discovered.pluginKey !== dirName) {
    return {
      pluginKey: dirName,
      rootDir: versionDir,
      error: `manifest id "${discovered.manifest.id}" does not match install directory "${dirName}"`,
      isDev: false
    }
  }
  return { ...discovered, contentHash }
}

async function readInstalledPlugins(
  pluginsDir: string,
  entries: readonly Dirent[],
  hostVersion: string
): Promise<DiscoveredPlugin[]> {
  const results = Array.from({ length: entries.length }) as DiscoveredPlugin[]
  let nextIndex = 0
  const readers = Array.from(
    { length: Math.min(INSTALLED_PLUGIN_DISCOVERY_CONCURRENCY, entries.length) },
    async () => {
      while (nextIndex < entries.length) {
        const index = nextIndex++
        const entry = entries[index]!
        results[index] = await readInstalledPlugin(
          join(pluginsDir, entry.name),
          entry.name,
          hostVersion
        )
      }
    }
  )
  await Promise.all(readers)
  return results
}

export async function discoverPlugins(options: {
  pluginsDir: string
  devPluginPaths: readonly string[]
  hostVersion: string
  requiredPluginKeys?: readonly string[] | undefined
  persistLockfileRecovery?: boolean
}): Promise<DiscoveredPlugin[]> {
  const discovered: DiscoveredPlugin[] = []
  let entries: Dirent[] = []
  try {
    entries = await readdir(options.pluginsDir, { withFileTypes: true })
  } catch {
    // A missing plugins dir just means no plugins are installed yet.
  }
  const installedEntries = entries.filter(
    (entry) => entry.isDirectory() && isQualifiedPluginKey(entry.name)
  )
  // Bound parallel immutable-manifest reads to avoid exhausting file handles.
  discovered.push(
    ...(await readInstalledPlugins(options.pluginsDir, installedEntries, options.hostVersion))
  )
  const requiredKeys = new Set(options.requiredPluginKeys ?? getRequiredTeamPlugins())
  if (requiredKeys.size > 0) {
    const lock = await readPluginLockfile(options.pluginsDir, {
      persistRecovery: options.persistLockfileRecovery
    })
    for (const plugin of discovered) {
      if (!isInvalidDiscoveredPlugin(plugin) && requiredKeys.has(plugin.pluginKey)) {
        const entry = lock.plugins[plugin.pluginKey]
        if (
          entry?.contentHash === plugin.contentHash &&
          entry.version === plugin.manifest.version
        ) {
          plugin.teamPolicyInstall = entry
        }
      }
    }
  }
  const devPaths = teamAllowsMemberPluginSource() ? options.devPluginPaths : []
  for (const devPath of devPaths) {
    // Why read the count first: a save during the read bumps it again and schedules another refresh.
    const devChangeCount = pluginDevChangeCount(devPath)
    const plugin = {
      ...(await readManifestDir(devPath, options.hostVersion, true)),
      devChangeCount
    }
    // Dev paths override installed identities; two dev paths still cannot claim one identity.
    if (!isInvalidDiscoveredPlugin(plugin)) {
      if (requiredKeys.has(plugin.pluginKey)) {
        continue
      }
      const collision = discovered.find(
        (existing) =>
          !isInvalidDiscoveredPlugin(existing) && existing.pluginKey === plugin.pluginKey
      )
      if (collision) {
        discovered.splice(discovered.indexOf(collision), 1)
      }
    }
    discovered.push(plugin)
  }
  return discovered
}
