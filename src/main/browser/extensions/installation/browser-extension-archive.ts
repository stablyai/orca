import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { parseZipCentralDirectory, readZipEntryBytes } from '#shared/archives/zip-central-directory'
import { mapWithConcurrencyUntilFailure } from '#shared/concurrency/map-with-concurrency'
import {
  isParentDirectorySegment,
  resolveInsideExtensionDirectory
} from './browser-extension-manifest'

/** Unpacks a verified CRX's zip archive without letting any entry land outside the target folder. */

const MAX_ENTRIES = 20_000
const MAX_UNPACKED_BYTES = 512 * 1024 * 1024

export type BrowserExtensionArchiveEntry = { path: string; data: Uint8Array }

/** Relative, forward-slash names only: no absolute paths, drive letters, backslashes, empty or `.`
 *  segments, or parent references. */
export function isSafeArchiveEntryName(name: string): boolean {
  if (!name || name.length > 1024 || name.includes('\0') || name.includes('\\')) {
    return false
  }
  if (name.startsWith('/') || /^[a-zA-Z]:/.test(name)) {
    return false
  }
  const segments = name.replace(/\/$/, '').split('/')
  return segments.every(
    (segment) => segment !== '' && segment !== '.' && !isParentDirectorySegment(segment)
  )
}

/** Files in the archive, after rejecting any unsafe name or an archive too large to unpack. */
export async function readBrowserExtensionArchive(
  archive: Uint8Array
): Promise<BrowserExtensionArchiveEntry[]> {
  let centralEntries
  try {
    centralEntries = parseZipCentralDirectory(archive, MAX_ENTRIES)
  } catch (error) {
    if (error instanceof Error && error.message.includes('maximum entry count')) {
      throw new Error('Extension package is too large')
    }
    throw error
  }
  let declaredBytes = 0
  const seen = new Set<string>()
  const fileEntries = []
  // Validate every entry name and declared size before inflating a single byte so a bomb never expands.
  for (const entry of centralEntries) {
    declaredBytes += entry.uncompressedSize
    if (!isSafeArchiveEntryName(entry.name) || seen.has(entry.name)) {
      throw new Error(`Extension package has an unsafe file name: ${JSON.stringify(entry.name)}`)
    }
    seen.add(entry.name)
    if (seen.size > MAX_ENTRIES || declaredBytes > MAX_UNPACKED_BYTES) {
      throw new Error('Extension package is too large')
    }
    if (!entry.name.endsWith('/')) {
      fileEntries.push(entry)
    }
  }
  const entries: BrowserExtensionArchiveEntry[] = []
  let unpackedBytes = 0
  for (const entry of fileEntries) {
    const remainingBudget = MAX_UNPACKED_BYTES - unpackedBytes
    if (entry.uncompressedSize > remainingBudget) {
      throw new Error('Extension package is too large')
    }
    let data: Uint8Array
    try {
      data = await readZipEntryBytes(archive, entry, remainingBudget)
    } catch (error) {
      if (
        error instanceof Error &&
        (('code' in error && error.code === 'ERR_BUFFER_TOO_LARGE') ||
          error.message.includes('maximum unpacked size'))
      ) {
        throw new Error('Extension package is too large')
      }
      throw error
    }
    unpackedBytes += data.byteLength
    if (unpackedBytes > MAX_UNPACKED_BYTES) {
      throw new Error('Extension package is too large')
    }
    entries.push({ path: entry.name, data })
  }
  return entries
}

/** Writes entries under `directory`, re-checking each resolved path stays inside it. */
export async function writeBrowserExtensionArchive(
  entries: BrowserExtensionArchiveEntry[],
  directory: string
): Promise<void> {
  const root = resolve(directory)
  const validated: { target: string; data: Uint8Array }[] = []
  const dirs = new Set<string>()
  for (const entry of entries) {
    const target = isSafeArchiveEntryName(entry.path)
      ? resolveInsideExtensionDirectory(root, entry.path)
      : null
    if (!target) {
      throw new Error(`Extension package has an unsafe file name: ${JSON.stringify(entry.path)}`)
    }
    validated.push({ target, data: entry.data })
    const parent = dirname(target)
    if (parent !== root) {
      dirs.add(parent)
    }
  }
  await mkdir(root, { recursive: true })
  // Staging cleanup on failure must wait for every started operation.
  await mapWithConcurrencyUntilFailure([...dirs], 4, (dir) => mkdir(dir, { recursive: true }))
  // Why 'wx': a duplicate name in the archive must fail rather than overwrite.
  await mapWithConcurrencyUntilFailure(validated, 4, ({ target, data }) =>
    writeFile(target, data, { flag: 'wx' })
  )
}
