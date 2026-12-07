import { createReadStream } from 'node:fs'
import { mkdir, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import {
  PLUGIN_CONTENT_HASH_PATTERN,
  pluginLockEntrySchema,
  type PluginInstallSource,
  type PluginLockEntry,
  type PluginLockfile
} from '../../../shared/plugins/installation/plugin-install-lockfile'
import type { PluginCatalogRelease } from '../../../shared/plugins/catalog/plugin-catalog-release'
import { isQualifiedPluginKey } from '../../../shared/plugins/manifest/plugin-manifest'
import { writePluginFileAtomically } from './plugin-atomic-file-write'
import { readPluginCurrentPointer } from './plugin-current-pointer'

const PROVENANCE_DIRECTORY = '.install-provenance'
const INSTALLED_OFFER_FILE = '.installed-catalog-offer.json'
const PROVENANCE_MAX_BYTES = 64 * 1024

function provenancePath(pluginDir: string, contentHash: string): string {
  if (!PLUGIN_CONTENT_HASH_PATTERN.test(contentHash)) {
    throw new Error('invalid plugin content hash')
  }
  return join(pluginDir, PROVENANCE_DIRECTORY, `${contentHash}.json`)
}

/** What a catalog said about these bytes when they were first published, kept with their record. */
export function recordedCatalogClaims(
  source: PluginInstallSource,
  release: PluginCatalogRelease | undefined,
  officialListing: boolean | undefined
): Pick<PluginLockEntry, 'authorRepository' | 'officialListing'> {
  if (source.kind !== 'marketplace') {
    return {}
  }
  return {
    ...(!release?.sourceUnavailable && release?.repository
      ? { authorRepository: release.repository }
      : {}),
    // Why stored: a later reinstall of these bytes keeps this record and reports it, not its own request.
    ...(officialListing !== undefined ? { officialListing } : {})
  }
}

/** Prewrites immutable provenance before the executable current pointer moves. */
export async function writePluginInstallProvenance(
  pluginDir: string,
  entry: PluginLockEntry
): Promise<void> {
  const parsedEntry = pluginLockEntrySchema.parse(entry)
  const directory = join(pluginDir, PROVENANCE_DIRECTORY)
  await mkdir(directory, { recursive: true, mode: 0o700 })
  await writePluginFileAtomically(
    provenancePath(pluginDir, parsedEntry.contentHash),
    JSON.stringify({ version: 1, entry: parsedEntry }, null, 2),
    { mode: 0o600 }
  )
}

export async function readPluginInstallProvenance(
  pluginDir: string,
  contentHash: string
): Promise<PluginLockEntry | null> {
  try {
    return await readPluginInstallEntry(provenancePath(pluginDir, contentHash))
  } catch {
    return null
  }
}

/** The last catalog offer validated during publication, separate from immutable origin. */
export async function writeInstalledCatalogOffer(
  pluginDir: string,
  entry: PluginLockEntry
): Promise<void> {
  await writePluginFileAtomically(
    join(pluginDir, INSTALLED_OFFER_FILE),
    JSON.stringify({ version: 1, entry: pluginLockEntrySchema.parse(entry) }),
    { mode: 0o600 }
  )
}

// One receipt is deliberate; callers fail closed to review when a rollback identity mismatches.
export function readInstalledCatalogOffer(pluginDir: string): Promise<PluginLockEntry | null> {
  return readPluginInstallEntry(join(pluginDir, INSTALLED_OFFER_FILE))
}

async function readPluginInstallEntry(path: string): Promise<PluginLockEntry | null> {
  try {
    const chunks: Buffer[] = []
    let totalBytes = 0
    for await (const chunk of createReadStream(path)) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      totalBytes += bytes.byteLength
      if (totalBytes > PROVENANCE_MAX_BYTES) {
        return null
      }
      chunks.push(bytes)
    }
    const raw = JSON.parse(Buffer.concat(chunks, totalBytes).toString('utf8')) as {
      version?: unknown
      entry?: unknown
    }
    if (raw.version !== 1) {
      return null
    }
    const parsed = pluginLockEntrySchema.safeParse(raw.entry)
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

/** Repairs interrupted publications from provenance and drops entries whose install directory is gone. */
export async function recoverPluginLockfile(
  pluginsDir: string,
  lock: PluginLockfile
): Promise<{ lock: PluginLockfile; changed: boolean }> {
  const plugins = { ...lock.plugins }
  let changed = false
  const directories = await readdir(pluginsDir, { withFileTypes: true }).catch(() => null)
  if (directories) {
    // Why: a removal interrupted after deleting files must not leave a phantom lock entry.
    const present = new Set(directories.map((entry) => entry.name))
    for (const pluginKey of Object.keys(plugins)) {
      if (!present.has(pluginKey)) {
        delete plugins[pluginKey]
        changed = true
      }
    }
  }
  for (const directory of directories ?? []) {
    if (!directory.isDirectory() || !isQualifiedPluginKey(directory.name)) {
      continue
    }
    const pluginDir = join(pluginsDir, directory.name)
    const contentHash = await readPluginCurrentPointer(pluginDir).catch(() => null)
    if (!contentHash || !PLUGIN_CONTENT_HASH_PATTERN.test(contentHash)) {
      continue
    }
    const provenance = await readPluginInstallProvenance(pluginDir, contentHash)
    if (
      !provenance ||
      provenance.pluginKey !== directory.name ||
      provenance.contentHash !== contentHash
    ) {
      continue
    }
    if (JSON.stringify(plugins[directory.name]) !== JSON.stringify(provenance)) {
      plugins[directory.name] = provenance
      changed = true
    }
  }
  return { lock: { version: 1, plugins }, changed }
}

export async function prunePluginInstallProvenance(
  pluginDir: string,
  retained: ReadonlySet<string>
): Promise<void> {
  const directory = join(pluginDir, PROVENANCE_DIRECTORY)
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => [])
  await Promise.all(
    entries
      .filter(
        (entry) =>
          entry.isFile() &&
          entry.name.endsWith('.json') &&
          PLUGIN_CONTENT_HASH_PATTERN.test(entry.name.slice(0, -'.json'.length)) &&
          !retained.has(entry.name.slice(0, -'.json'.length))
      )
      .map((entry) => rm(join(directory, entry.name), { force: true }))
  )
}
