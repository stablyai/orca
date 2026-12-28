import { constants } from 'node:fs'
import { copyFile, opendir, readFile, symlink } from 'node:fs/promises'
import module from 'node:module'
import { basename, join, relative } from 'node:path'
import { crc32 } from 'node:zlib'

/** Node replaces misses by rename. Keep the packaged files untouched even on writable installs. */
export async function seedCoreCompileCache(): Promise<void> {
  const active = module.getCompileCacheDir?.()
  if (!active) {
    return
  }
  const cache = await opendir(active, { bufferSize: 1 })
  try {
    if (await cache.read()) {
      return
    }
  } finally {
    await cache.close()
  }
  const resources = process.resourcesPath
  const shipped = join(resources, 'node-compile-cache', 'core')
  const manifest: unknown = JSON.parse(await readFile(join(shipped, 'manifest.json'), 'utf8'))
  if (
    !manifest ||
    typeof manifest !== 'object' ||
    !('tag' in manifest) ||
    manifest.tag !== basename(active) ||
    !('entries' in manifest) ||
    !Array.isArray(manifest.entries)
  ) {
    return
  }
  const seed = crc32(Buffer.from([0]))
  const entries: unknown[] = manifest.entries
  for (const entry of entries) {
    if (
      !entry ||
      typeof entry !== 'object' ||
      !('module' in entry) ||
      !('file' in entry) ||
      typeof entry.module !== 'string' ||
      typeof entry.file !== 'string' ||
      !/^[0-9a-f]{8}$/.test(entry.file)
    ) {
      continue
    }
    const key = crc32(relative(active, join(resources, entry.module)), seed)
      .toString(16)
      .padStart(8, '0')
    const source = join(shipped, manifest.tag, entry.file)
    const destination = join(active, key)
    try {
      await (process.platform === 'win32'
        ? copyFile(source, destination, constants.COPYFILE_EXCL)
        : symlink(source, destination))
    } catch {
      // A concurrent launch may have populated this entry.
    }
  }
}
