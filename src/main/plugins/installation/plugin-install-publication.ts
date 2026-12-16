import { readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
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
import { readPluginLockfile, writePluginLockfile } from './plugin-install-lockfile-store'
import {
  prunePluginInstallProvenance,
  readPluginInstallProvenance,
  restorePluginInstallProvenance,
  writePluginInstallProvenance
} from './plugin-install-provenance'

export class PluginInstallBlockedError extends Error {}

export type PluginPublicationCanceled = (currentContentHash: string) => void

/** Publish recoverable executable/provenance identity; retain one predecessor for rollback. */
export async function publishPluginInstall(input: {
  pluginsDir: string
  pluginDir: string
  entry: PluginLockEntry
  blockedPluginReason?: (pluginKey: string) => string | null
  beforePublish?: () => Promise<void | PluginPublicationCanceled>
}): Promise<void> {
  const { pluginDir, entry } = input
  const previousContentHash = await readPluginCurrentPointer(pluginDir)
  const currentLock = await readPluginLockfile(input.pluginsDir)
  const candidate = await readPluginInstallProvenance(pluginDir, entry.contentHash)
  const priorProvenance =
    candidate?.pluginKey === entry.pluginKey && candidate.contentHash === entry.contentHash
      ? candidate
      : null
  const reinstall = previousContentHash === entry.contentHash
  const locked = currentLock.plugins[entry.pluginKey]
  const legacyCurrentEntry = reinstall && locked?.contentHash === entry.contentHash ? locked : null
  // Same-byte reinstalls preserve immutable provenance; interrupted source changes must not appear published.
  const existingProvenance = reinstall ? priorProvenance : null
  const publishedEntry = existingProvenance ?? legacyCurrentEntry ?? entry
  const assertAllowed = (): void => {
    const error =
      pluginInstallPolicyError(publishedEntry) ??
      input.blockedPluginReason?.(publishedEntry.pluginKey)
    if (error) {
      throw new PluginInstallBlockedError(error)
    }
  }
  assertAllowed()
  const nextLock = upsertPluginLock(currentLock, publishedEntry)
  // Provenance repairs crashes between pointer and global-index publication.
  if (!existingProvenance) {
    await writePluginInstallProvenance(pluginDir, publishedEntry)
  }
  const publication: { onCanceled?: PluginPublicationCanceled; pointerPublished: boolean } = {
    pointerPublished: false
  }
  try {
    await writePluginCurrentPointer(pluginDir, entry.contentHash, {
      afterWrite: async () => {
        assertAllowed()
        publication.onCanceled = (await input.beforePublish?.()) ?? undefined
      },
      // Recheck on every attempt, including after Windows rename backoff.
      beforeRename: assertAllowed
    })
    publication.pointerPublished = true
    await writePluginLockfile(input.pluginsDir, nextLock)
  } catch (publicationError) {
    if (publication.pointerPublished) {
      try {
        await restorePluginCurrentPointer(pluginDir, previousContentHash)
      } catch (rollbackError) {
        throw new AggregateError(
          [publicationError, rollbackError],
          'plugin install publication and pointer rollback both failed'
        )
      }
    }
    if (!reinstall) {
      await restorePluginInstallProvenance(pluginDir, entry.contentHash, priorProvenance)
    }
    if (
      !publication.pointerPublished &&
      publicationError instanceof PluginInstallBlockedError &&
      publication.onCanceled &&
      previousContentHash &&
      (await readPluginCurrentPointer(pluginDir)) === previousContentHash
    ) {
      publication.onCanceled(previousContentHash)
    }
    throw publicationError
  }
  // Reinstalling B must not collapse an existing A rollback into {B}.
  if (!reinstall) {
    await pruneHistoricalVersions(
      pluginDir,
      new Set(
        [entry.contentHash, previousContentHash].filter(
          (hash): hash is string =>
            typeof hash === 'string' && PLUGIN_CONTENT_HASH_PATTERN.test(hash)
        )
      )
    ).catch(() => undefined)
  }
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
