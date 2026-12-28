import { createReadStream } from 'node:fs'
import { lstat, mkdir, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import {
  PLUGIN_CONTENT_HASH_PATTERN,
  pluginLockEntrySchema,
  type PluginLockEntry,
  type PluginLockfile
} from '../../../shared/plugins/installation/plugin-install-lockfile'
import { isQualifiedPluginKey } from '../../../shared/plugins/manifest/plugin-manifest'
import { writePluginFileAtomically } from './plugin-atomic-file-write'
import { readPluginCurrentPointer } from './plugin-current-pointer'

const PROVENANCE_DIRECTORY = '.install-provenance'
const PROVENANCE_MAX_BYTES = 64 * 1024

function provenancePath(pluginDir: string, contentHash: string): string {
  if (!PLUGIN_CONTENT_HASH_PATTERN.test(contentHash)) {
    throw new Error('invalid plugin content hash')
  }
  return join(pluginDir, PROVENANCE_DIRECTORY, `${contentHash}.json`)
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
    const chunks: Buffer[] = []
    let totalBytes = 0
    for await (const chunk of createReadStream(provenancePath(pluginDir, contentHash))) {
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

export async function discardUnpublishedPluginVersion(
  pluginDir: string,
  contentHash: string
): Promise<void> {
  const metadata = provenancePath(pluginDir, contentHash)
  if ((await readPluginCurrentPointer(pluginDir)) === contentHash) {
    return
  }
  await rm(join(pluginDir, contentHash), { recursive: true, force: true })
  await rm(metadata, { force: true })
}

/** Automatic approval must verify the published bytes for this key, even after an interrupted install. */
export async function readCurrentPluginProvenance(
  pluginsDir: string,
  pluginKey: string
): Promise<PluginLockEntry | null> {
  if (!isQualifiedPluginKey(pluginKey)) {
    return null
  }
  const pluginDir = join(pluginsDir, pluginKey)
  const directory = await lstat(pluginDir).catch(() => null)
  if (!directory?.isDirectory()) {
    return null
  }
  return readCurrentEntry(pluginDir, pluginKey)
}

async function readCurrentEntry(
  pluginDir: string,
  pluginKey: string
): Promise<PluginLockEntry | null> {
  const contentHash = await readPluginCurrentPointer(pluginDir).catch(() => null)
  if (!contentHash || !PLUGIN_CONTENT_HASH_PATTERN.test(contentHash)) {
    return null
  }
  const entry = await readPluginInstallProvenance(pluginDir, contentHash)
  return entry?.pluginKey === pluginKey && entry.contentHash === contentHash ? entry : null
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
    const provenance = await readCurrentEntry(join(pluginsDir, directory.name), directory.name)
    if (!provenance) {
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
