import { readdir, rm, rmdir } from 'node:fs/promises'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { findTeamPluginBlock, teamAllowsPluginInstallSource } from './plugin-team-install-policy'
import { requiredPluginInstallError } from './required-plugin-release-policy'
import {
  PLUGIN_CONTENT_HASH_PATTERN,
  upsertPluginLock,
  type PluginLockEntry
} from '../../../shared/plugins/installation/plugin-install-lockfile'
import {
  readPluginCurrentPointer,
  restorePluginCurrentPointer,
  writePluginCurrentPointer
} from './plugin-current-pointer'
import type { PluginManifest } from '../../../shared/plugins/manifest/plugin-manifest'
import { readPluginLockfile, writePluginLockfile } from './plugin-install-lockfile-store'
import {
  prunePluginInstallProvenance,
  readPluginInstallProvenance,
  writeInstalledCatalogOffer,
  writePluginInstallProvenance
} from './plugin-install-provenance'

/** Wraps the publish step: `previous` is the install it replaces, `staged` the validated manifest. */
export type PluginPublicationGuard = (
  publish: () => Promise<void>,
  previous: PluginLockEntry | undefined,
  staged: PluginManifest
) => Promise<void>

/** Publish recoverable executable/provenance identity; retain one predecessor for rollback.
 *  Returns the earlier record kept for identical bytes when it names another source or commit. */
export async function publishPluginInstall(input: {
  pluginsDir: string
  pluginDir: string
  entry: PluginLockEntry
  withPublication?: (publish: () => Promise<void>) => Promise<void>
}): Promise<PluginLockEntry | null> {
  const previousContentHash = await readPluginCurrentPointer(input.pluginDir)
  const currentLock = await readPluginLockfile(input.pluginsDir)
  const provenanceCandidate =
    previousContentHash === input.entry.contentHash
      ? await readPluginInstallProvenance(input.pluginDir, input.entry.contentHash)
      : null
  const matchesCurrentIdentity = (entry: PluginLockEntry | undefined | null): boolean =>
    entry?.pluginKey === input.entry.pluginKey && entry.contentHash === input.entry.contentHash
  const existingProvenance = matchesCurrentIdentity(provenanceCandidate)
    ? provenanceCandidate
    : null
  const legacyLockEntry = currentLock.plugins[input.entry.pluginKey]
  const legacyCurrentEntry =
    previousContentHash === input.entry.contentHash && matchesCurrentIdentity(legacyLockEntry)
      ? legacyLockEntry
      : null
  // Same-byte reinstalls preserve immutable provenance; interrupted source changes must not appear published.
  const publishedEntry = existingProvenance ?? legacyCurrentEntry ?? input.entry
  const write = async (): Promise<void> => {
    const policyError = pluginInstallPolicyError(publishedEntry)
    if (policyError) {
      throw new Error(policyError)
    }
    const nextLock = upsertPluginLock(currentLock, publishedEntry)
    // Provenance repairs crashes between pointer and global-index publication.
    if (!existingProvenance) {
      await writePluginInstallProvenance(input.pluginDir, publishedEntry)
    }
    const currentPolicyError = pluginInstallPolicyError(publishedEntry)
    if (currentPolicyError) {
      throw new Error(currentPolicyError)
    }
    await writePluginCurrentPointer(input.pluginDir, input.entry.contentHash)
    try {
      await writePluginLockfile(input.pluginsDir, nextLock)
    } catch (publicationError) {
      try {
        await restorePluginCurrentPointer(input.pluginDir, previousContentHash)
      } catch (rollbackError) {
        throw new AggregateError(
          [publicationError, rollbackError],
          'plugin install publication and pointer rollback both failed'
        )
      }
      throw publicationError
    }
    if (input.withPublication && input.entry.source.kind === 'marketplace') {
      // The files already landed; missing offer metadata must fail approval closed, not undo them.
      await writeInstalledCatalogOffer(input.pluginDir, input.entry).catch((error: unknown) => {
        console.warn(`[plugins] could not retain ${input.entry.pluginKey}'s catalog offer:`, error)
      })
    }
  }
  await (input.withPublication ? input.withPublication(write) : write())
  // Reinstalling B must not collapse an existing A rollback into {B}.
  if (previousContentHash !== input.entry.contentHash) {
    await pruneHistoricalVersions(
      input.pluginDir,
      new Set(
        [input.entry.contentHash, previousContentHash].filter(
          (hash): hash is string =>
            typeof hash === 'string' && PLUGIN_CONTENT_HASH_PATTERN.test(hash)
        )
      )
    ).catch(() => undefined)
  }
  return isDeepStrictEqual(publishedEntry.source, input.entry.source) &&
    publishedEntry.resolvedCommit === input.entry.resolvedCommit
    ? null
    : publishedEntry
}

function pluginInstallPolicyError(entry: PluginLockEntry): string | null {
  if (entry.source.kind === 'bundled') {
    return null
  }
  return (
    findTeamPluginBlock(entry.pluginKey)?.reason ??
    (!teamAllowsPluginInstallSource(entry.source)
      ? 'This plugin source is turned off by your team.'
      : requiredPluginInstallError(entry))
  )
}

async function pruneHistoricalVersions(pluginDir: string, retained: ReadonlySet<string>) {
  const entries = await readdir(pluginDir, { withFileTypes: true })
  await Promise.all(
    entries
      .filter(
        (entry) =>
          entry.isDirectory() &&
          PLUGIN_CONTENT_HASH_PATTERN.test(entry.name) &&
          !retained.has(entry.name)
      )
      .map((entry) => rm(join(pluginDir, entry.name), { recursive: true, force: true }))
  )
  await prunePluginInstallProvenance(pluginDir, retained)
}

/** Keep existing versions intact; discard an unpublished attempt and its empty container. */
export async function discardUnpublishedPluginVersion(
  pluginDir: string,
  contentHash: string,
  created: boolean
): Promise<void> {
  if (created && (await readPluginCurrentPointer(pluginDir)) !== contentHash) {
    await rm(join(pluginDir, contentHash), { recursive: true, force: true })
    await rmdir(pluginDir).catch(() => undefined)
  }
}
