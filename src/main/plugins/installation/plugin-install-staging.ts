import { createHash } from 'node:crypto'
import { lstat, mkdir, realpath, rm } from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'
import {
  PLUGIN_MANIFEST_FILENAME,
  parseHostPluginManifest,
  qualifiedPluginKey,
  satisfiesOrcaEngineRange,
  type PluginManifest,
  type PluginManifestWithPublisher
} from '../../../shared/plugins/manifest/plugin-manifest'
import { withPluginPublisher } from '../../../shared/plugins/installation/plugin-publisher-derivation'
import { splitQualifiedPluginKey } from '../../../shared/plugins/catalog/plugin-marketplace'
import { releaseAuthorRepository } from '../../../shared/plugins/catalog/plugin-repository-link'
import { pluginManifestCompatibilityError } from '../../../shared/plugins/manifest/plugin-manifest-compatibility'
import { fingerprintPluginConsent } from '../../../shared/plugins/approval/plugin-consent-fingerprint'
import {
  pluginCatalogReleaseError,
  type PluginCatalogRelease
} from '../../../shared/plugins/catalog/plugin-catalog-release'
import type {
  PluginInstallSource,
  PluginLockEntry
} from '../../../shared/plugins/installation/plugin-install-lockfile'
import {
  validatePluginInstallTree,
  type PluginInstallTreeKind
} from '../artifacts/plugin-artifact-validation'
import { renameWithWindowsRetry } from '../../filesystem/windows-rename-retry'
import { hashPluginTree } from '../artifacts/plugin-content-hash'
import { pluginInstallFiles } from '#shared/plugins/installation/plugin-install-files'
import { verifyHashAddressedPluginContent } from '../artifacts/plugin-content-integrity'
import { publishPluginInstall } from './plugin-install-publication'
import { discardUnpublishedPluginVersion } from './plugin-install-provenance'
import { readPluginManifestFileText } from '../artifacts/plugin-manifest-file'
import { withoutByteOrderMark } from '#shared/text/byte-order-mark'
import { pluginInstallTrustError } from './plugin-install-trust'
import { pluginCatalogTakeoverError } from './plugin-catalog-install-guard'
import { readPluginLockfile } from './plugin-install-lockfile-store'
import { copyPath } from '../../../shared/copy-path'
import { errorMessage } from '../../../shared/errors/error-message'

export type PluginInstallResult =
  | {
      ok: true
      pluginKey: string
      version: string
      contentHash: string
      consentFingerprint: string
      resolvedCommit: string | null
    }
  | { ok: false; error: string }

export type PluginInstallInspection =
  | {
      ok: true
      manifest: PluginManifestWithPublisher
      pluginKey: string
      contentHash: string
      consentFingerprint: string
    }
  | { ok: false; error: string }

async function readInstallManifest(
  rootDir: string,
  hostVersion: string
): Promise<{ ok: true; manifest: PluginManifest; text: string } | { ok: false; error: string }> {
  let text: string
  let raw: unknown
  try {
    text = await readPluginManifestFileText(rootDir)
    raw = JSON.parse(withoutByteOrderMark(text))
  } catch (error) {
    return {
      ok: false,
      error: `unreadable ${PLUGIN_MANIFEST_FILENAME}: ${errorMessage(error)}`
    }
  }
  const parsed = parseHostPluginManifest(raw)
  if (!parsed.ok) {
    const incompatible = pluginManifestCompatibilityError(raw, hostVersion)
    return { ok: false, error: incompatible ?? `invalid manifest: ${parsed.error}` }
  }
  if (!satisfiesOrcaEngineRange(hostVersion, parsed.manifest.engines.orca)) {
    return {
      ok: false,
      error: `plugin requires Orca ${parsed.manifest.engines.orca} (this is ${hostVersion})`
    }
  }
  return { ok: true, manifest: parsed.manifest, text }
}

/** Who names the install: a listing's exact key, or a publisher derived from the source. */
export type PluginInstallIdentity = { pluginKey: string } | { publisher: string }

function identityPublisher(identity: PluginInstallIdentity): string {
  return 'pluginKey' in identity
    ? (splitQualifiedPluginKey(identity.pluginKey)?.publisher ?? '')
    : identity.publisher
}

/** Preview and install share tree verification so reviewed bytes obey install policy. */
export async function inspectPluginInstallTree(input: {
  rootDir: string
  tree: PluginInstallTreeKind
  hostVersion: string
  identity: PluginInstallIdentity
  /** Catalog-pinned release these bytes must match exactly. */
  release?: { record: PluginCatalogRelease; resolvedCommit: string | null }
}): Promise<PluginInstallInspection> {
  const sourceManifest = await readInstallManifest(input.rootDir, input.hostVersion)
  if (!sourceManifest.ok) {
    return sourceManifest
  }
  // Why the listing's publisher: catalogs derive it, so a manifest's own `publisher` is ignored.
  const manifest = withPluginPublisher(sourceManifest.manifest, identityPublisher(input.identity))
  const pluginKey = qualifiedPluginKey(manifest)
  if ('pluginKey' in input.identity && pluginKey !== input.identity.pluginKey) {
    return {
      ok: false,
      error: `plugin manifest id ${manifest.id} does not match marketplace listing ${input.identity.pluginKey}`
    }
  }
  const declaredArtifacts = await validatePluginInstallTree(input.rootDir, manifest, input.tree)
  if (!declaredArtifacts.ok) {
    return { ok: false, error: `invalid declared artifact: ${declaredArtifacts.error}` }
  }
  const fileDigests = input.tree === 'source' ? new Map<string, string>() : undefined
  const treeHash = await hashPluginTree(input.rootDir, {
    fileDigests,
    include: input.tree === 'source' ? pluginInstallFiles(manifest)?.includes : undefined
  })
  if (!treeHash.ok) {
    return { ok: false, error: treeHash.error }
  }
  // Pin the selection to the manifest bytes hashed with the tree, even if an editor saves mid-install.
  if (fileDigests) {
    const digest =
      fileDigests.get(PLUGIN_MANIFEST_FILENAME) ??
      [...fileDigests].find(([path]) => path.toLowerCase() === PLUGIN_MANIFEST_FILENAME)?.[1]
    if (digest !== createHash('sha256').update(sourceManifest.text).digest('hex')) {
      return { ok: false, error: 'plugin manifest changed during inspection; try again' }
    }
  }
  const releaseError =
    input.release &&
    pluginCatalogReleaseError({
      release: input.release.record,
      manifest,
      resolvedCommit: input.release.resolvedCommit,
      contentHash: treeHash.hash
    })
  if (releaseError) {
    return { ok: false, error: releaseError }
  }
  return {
    ok: true,
    manifest,
    pluginKey,
    contentHash: treeHash.hash,
    consentFingerprint: fingerprintPluginConsent(manifest, treeHash.hash)
  }
}

export async function installStagedPluginTree(input: {
  pluginsDir: string
  stagingDir: string
  hostVersion: string
  source: PluginInstallSource
  resolvedCommit: string | null
  identity: PluginInstallIdentity
  release?: PluginCatalogRelease
  /** Bytes approved at staging; refuse before copying if the source changed. */
  expectedContentHash?: string
  blockedPluginReason?: (pluginKey: string) => string | null
  /** A refusal decided by the inspected manifest itself, e.g. full access being off. */
  manifestError?: (manifest: PluginManifest) => string | null
  /** Runs inside the install lock only after all validation succeeds, right before publication. */
  beforePublish?: () => Promise<void>
}): Promise<PluginInstallResult> {
  // The desktop release index pins the whole packaged tree, including files outside a source selection.
  const tree = input.source.kind === 'bundled' ? 'bundled' : 'source'
  const sourceInspection = await inspectPluginInstallTree({
    rootDir: input.stagingDir,
    tree,
    hostVersion: input.hostVersion,
    identity: input.identity,
    ...(input.release
      ? { release: { record: input.release, resolvedCommit: input.resolvedCommit } }
      : {})
  })
  if (!sourceInspection.ok) {
    return sourceInspection
  }
  if (
    input.expectedContentHash !== undefined &&
    sourceInspection.contentHash !== input.expectedContentHash
  ) {
    return {
      ok: false,
      error:
        tree === 'bundled'
          ? 'bundled plugin content does not match its release index'
          : 'the plugin folder changed while it was being installed; run again'
    }
  }
  const trustError = pluginInstallTrustError(sourceInspection.pluginKey, input.source)
  if (trustError) {
    return { ok: false, error: trustError }
  }
  // Why: marketplace installs check this before checkout; a direct source learns its key only here.
  if (input.source.kind === 'git' || input.source.kind === 'local-path') {
    const installed = (await readPluginLockfile(input.pluginsDir)).plugins[
      sourceInspection.pluginKey
    ]
    const takeoverError = pluginCatalogTakeoverError(
      sourceInspection.pluginKey,
      installed?.source,
      null,
      []
    )
    if (takeoverError) {
      return { ok: false, error: takeoverError }
    }
  }
  const blockedReason = input.blockedPluginReason?.(sourceInspection.pluginKey)
  if (blockedReason) {
    return { ok: false, error: `plugin is blocked by Orca's safety list: ${blockedReason}` }
  }
  const manifestError = input.manifestError?.(sourceInspection.manifest)
  if (manifestError) {
    return { ok: false, error: manifestError }
  }
  let manifest = sourceInspection.manifest
  const pluginKey = sourceInspection.pluginKey
  const pluginDir = join(input.pluginsDir, pluginKey)
  const versionDir = join(pluginDir, sourceInspection.contentHash)
  const existing = await verifyHashAddressedPluginContent({
    rootDir: versionDir,
    contentHash: sourceInspection.contentHash
  })
  let addedVersion = false
  if (!existing.ok) {
    const stagedVersionDir = `${versionDir}.staging`
    try {
      await rm(stagedVersionDir, { recursive: true, force: true })
      await mkdir(pluginDir, { recursive: true })
      // Rehash the copy before publication because the source may change during copying.
      // Why: verbatimSymlinks copies a linked root as a link (EPERM on Windows, symlinked install on POSIX).
      const stagingRoot = await realpath(input.stagingDir).catch(() => resolve(input.stagingDir))
      const files = tree === 'source' ? pluginInstallFiles(manifest) : undefined
      await copyPath(stagingRoot, stagedVersionDir, {
        recursive: true,
        verbatimSymlinks: true,
        // Exclude source-control metadata before copying so repository size cannot bypass install limits.
        filter: (source) => {
          const fromRoot = relative(stagingRoot, resolve(source))
          if (fromRoot === '.git' || fromRoot.startsWith(`.git${sep}`)) {
            return false
          }
          if (!files || !fromRoot) {
            return true
          }
          const path = fromRoot.split(sep).join('/')
          return files.includes(path) || files.parents.has(path)
        }
      })
      const copiedHash = await hashPluginTree(stagedVersionDir)
      if (!copiedHash.ok || copiedHash.hash !== sourceInspection.contentHash) {
        return {
          ok: false,
          error: copiedHash.ok
            ? 'plugin content changed while it was being copied'
            : copiedHash.error
        }
      }
      const copiedManifest = await readInstallManifest(stagedVersionDir, input.hostVersion)
      if (!copiedManifest.ok) {
        return { ok: false, error: `copied ${copiedManifest.error}` }
      }
      if (copiedManifest.manifest.id !== manifest.id) {
        return { ok: false, error: 'plugin manifest identity changed while it was being staged' }
      }
      manifest = withPluginPublisher(copiedManifest.manifest, manifest.publisher)
      const copiedArtifacts = await validatePluginInstallTree(
        stagedVersionDir,
        manifest,
        'installed'
      )
      if (!copiedArtifacts.ok) {
        return { ok: false, error: `copied artifact validation failed: ${copiedArtifacts.error}` }
      }
      // A damaged directory goes only once its replacement is proven to be the bytes it is named for.
      addedVersion = await lstat(versionDir).then(
        () => false,
        (error: NodeJS.ErrnoException) => error.code === 'ENOENT'
      )
      if (!addedVersion) {
        await rm(versionDir, { recursive: true, force: true })
      }
      await renameWithWindowsRetry(stagedVersionDir, versionDir)
    } catch (error) {
      return { ok: false, error: errorMessage(error) }
    } finally {
      await rm(stagedVersionDir, { recursive: true, force: true })
    }
  } else {
    const existingManifest = await readInstallManifest(versionDir, input.hostVersion)
    if (!existingManifest.ok) {
      return { ok: false, error: `installed ${existingManifest.error}` }
    }
    if (existingManifest.manifest.id !== manifest.id) {
      return { ok: false, error: 'installed plugin manifest identity does not match its directory' }
    }
    manifest = withPluginPublisher(existingManifest.manifest, manifest.publisher)
    const existingArtifacts = await validatePluginInstallTree(versionDir, manifest, 'installed')
    if (!existingArtifacts.ok) {
      return {
        ok: false,
        error: `installed artifact validation failed: ${existingArtifacts.error}`
      }
    }
  }
  const consentFingerprint = fingerprintPluginConsent(manifest, sourceInspection.contentHash)
  const authorRepository = releaseAuthorRepository(input.release)
  const entry: PluginLockEntry = {
    pluginKey,
    version: manifest.version,
    source: input.source,
    ...(input.source.kind === 'marketplace' && authorRepository ? { authorRepository } : {}),
    resolvedCommit: input.resolvedCommit,
    contentHash: sourceInspection.contentHash,
    consentFingerprint,
    // Why kept on update: install order decides which plugin replaces a built-in action.
    installedAt:
      (await readPluginLockfile(input.pluginsDir).catch(() => null))?.plugins[pluginKey]
        ?.installedAt ?? Date.now()
  }
  try {
    await input.beforePublish?.()
    await publishPluginInstall({ pluginsDir: input.pluginsDir, pluginDir, entry })
  } catch (error) {
    if (addedVersion) {
      await discardUnpublishedPluginVersion(pluginDir, entry.contentHash).catch(() => undefined)
    }
    return { ok: false, error: errorMessage(error) }
  }
  return {
    ok: true,
    pluginKey,
    version: manifest.version,
    contentHash: sourceInspection.contentHash,
    consentFingerprint,
    resolvedCommit: input.resolvedCommit
  }
}
