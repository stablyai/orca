import { readdir } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { readPluginInstallProvenance } from './plugin-install-provenance'
import { parseHostPluginManifest } from '../../../shared/plugins/manifest/plugin-manifest'
import { readPluginCurrentPointer, readPluginRolledBackFrom } from './plugin-current-pointer'
import { readPluginManifestText } from '../artifacts/plugin-manifest-file'
import { PLUGIN_CONTENT_HASH_PATTERN } from '../../../shared/plugins/installation/plugin-install-lockfile'

export type PluginRollbackCandidate =
  | { ok: true; currentContentHash: string; contentHash: string }
  | { ok: false; error: string }

/** The one retained version besides the current one; anything else is not a safe rollback. */
export async function findPluginRollbackCandidate(
  pluginDir: string
): Promise<PluginRollbackCandidate> {
  const currentContentHash = await readPluginCurrentPointer(pluginDir).catch(() => null)
  if (!currentContentHash) {
    return { ok: false, error: 'installed plugin has no current version' }
  }
  const directories = (await readdir(pluginDir, { withFileTypes: true }).catch(() => []))
    .filter(
      (entry) =>
        entry.isDirectory() &&
        PLUGIN_CONTENT_HASH_PATTERN.test(entry.name) &&
        entry.name !== currentContentHash
    )
    .map((entry) => entry.name)
  const candidates: string[] = []
  for (const hash of directories) {
    const provenance = await readPluginInstallProvenance(pluginDir, hash)
    if (provenance?.pluginKey === basename(pluginDir) && provenance.contentHash === hash) {
      candidates.push(hash)
      if (candidates.length > 1) {
        break
      }
    }
  }
  const [contentHash] = candidates
  if (candidates.length !== 1 || !contentHash) {
    return {
      ok: false,
      error:
        candidates.length === 0 ? 'no rollback version is available' : 'rollback state is ambiguous'
    }
  }
  return { ok: true, currentContentHash, contentHash }
}

/** Version a rollback would restore, for "Roll back to X"; null when none is safe to offer. */
export async function readPluginRollbackVersion(pluginDir: string): Promise<string | null> {
  const candidate = await findPluginRollbackCandidate(pluginDir)
  return candidate.ok ? readCandidateManifestVersion(pluginDir, candidate.contentHash) : null
}

/** Release the last rollback left, which auto-update skips; null once a later install ends the hold. */
export async function readPluginRolledBackFromVersion(pluginDir: string): Promise<string | null> {
  const rolledBackFrom = await readPluginRolledBackFrom(pluginDir).catch(() => null)
  if (!rolledBackFrom) {
    return null
  }
  const candidate = await findPluginRollbackCandidate(pluginDir)
  // Why: the marker counts only while it names the candidate, so any later install ends the hold.
  return candidate.ok && candidate.contentHash === rolledBackFrom
    ? readCandidateManifestVersion(pluginDir, rolledBackFrom)
    : null
}

async function readCandidateManifestVersion(
  pluginDir: string,
  contentHash: string
): Promise<string | null> {
  try {
    const parsed = parseHostPluginManifest(
      JSON.parse(await readPluginManifestText(join(pluginDir, contentHash)))
    )
    return parsed.ok ? parsed.manifest.version : null
  } catch {
    return null
  }
}
