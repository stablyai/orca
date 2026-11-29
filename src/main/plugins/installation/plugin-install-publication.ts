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
  removePluginInstallProvenance,
  writePluginInstallProvenance
} from './plugin-install-provenance'

export const PLUGIN_INSTALL_CANDIDATE_CHANGED = 'plugin install or update candidate changed'

/** Publish recoverable executable/provenance identity; retain one predecessor for rollback. */
export async function publishPluginInstall(input: {
  pluginsDir: string
  pluginDir: string
  entry: PluginLockEntry
  canReplace?: (previous: PluginLockEntry | undefined) => boolean
  createdVersion?: boolean
}): Promise<void> {
  const previousContentHash = await readPluginCurrentPointer(input.pluginDir)
  const currentLock = await readPluginLockfile(input.pluginsDir)
  const provenanceCandidate =
    previousContentHash === input.entry.contentHash || input.canReplace
      ? await readPluginInstallProvenance(input.pluginDir, input.entry.contentHash)
      : null
  const matchesCurrentIdentity = (entry: PluginLockEntry | undefined | null): boolean =>
    entry?.pluginKey === input.entry.pluginKey && entry.contentHash === input.entry.contentHash
  const existingProvenance =
    previousContentHash === input.entry.contentHash && matchesCurrentIdentity(provenanceCandidate)
      ? provenanceCandidate
      : null
  const legacyLockEntry = currentLock.plugins[input.entry.pluginKey]
  const legacyCurrentEntry =
    previousContentHash === input.entry.contentHash && matchesCurrentIdentity(legacyLockEntry)
      ? legacyLockEntry
      : null
  // Same-byte reinstalls preserve immutable provenance; interrupted source changes must not appear published.
  const retained = existingProvenance ?? legacyCurrentEntry
  const publishedEntry = enrichGitProvenance(retained, input.entry)
  const nextLock = upsertPluginLock(currentLock, publishedEntry)
  const assertMayPublish = (): void => {
    const policyError = pluginInstallPolicyError(publishedEntry)
    if (policyError) {
      throw new Error(policyError)
    }
    if (
      input.canReplace &&
      (legacyLockEntry?.contentHash !== previousContentHash || !input.canReplace(legacyLockEntry))
    ) {
      throw new Error(PLUGIN_INSTALL_CANDIDATE_CHANGED)
    }
  }
  let wroteProvenance = false
  try {
    assertMayPublish()
    // Provenance repairs crashes between pointer and global-index publication.
    if (publishedEntry !== existingProvenance) {
      await writePluginInstallProvenance(input.pluginDir, publishedEntry)
      wroteProvenance = true
    }
    assertMayPublish()
  } catch (error) {
    if (input.canReplace) {
      if (wroteProvenance) {
        await (provenanceCandidate && matchesCurrentIdentity(provenanceCandidate)
          ? writePluginInstallProvenance(input.pluginDir, provenanceCandidate)
          : removePluginInstallProvenance(input.pluginDir, input.entry.contentHash))
      }
      if (input.createdVersion && input.entry.contentHash !== previousContentHash) {
        await rm(join(input.pluginDir, input.entry.contentHash), { recursive: true, force: true })
      }
    }
    throw error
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
}

function enrichGitProvenance(
  retained: PluginLockEntry | null | undefined,
  next: PluginLockEntry
): PluginLockEntry {
  if (
    retained?.source.kind === 'git' &&
    next.source.kind === 'git' &&
    !retained.source.refKind &&
    next.source.refKind &&
    retained.source.url === next.source.url &&
    retained.source.ref === next.source.ref &&
    retained.resolvedCommit === next.resolvedCommit
  ) {
    return { ...retained, source: { ...retained.source, refKind: next.source.refKind } }
  }
  return retained ?? next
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
