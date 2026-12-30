import { createHash } from 'node:crypto'
import { copyFile, mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'

/** On Windows, give ZCode a user-writable copy of its bundled catalog; installing under Program Files makes its directory watcher hang. */
export async function writableZcodeCatalogPath(
  sourcePath: string,
  env: Record<string, string>,
  platform: NodeJS.Platform = process.platform
): Promise<string> {
  if (platform !== 'win32') {
    return sourcePath
  }
  const home = env.USERPROFILE?.trim() || env.HOME?.trim() || homedir()
  const cacheDir = join(home, '.zcode', 'v2', 'orca')
  const name = `${basename(sourcePath).replace(/\.json$/i, '')}-${createHash('sha256').update(sourcePath).digest('hex').slice(0, 16)}.json`
  const destination = join(cacheDir, name)
  if (destination === sourcePath) {
    return sourcePath
  }
  try {
    await mkdir(cacheDir, { recursive: true })
    await copyFile(sourcePath, destination)
    return destination
  } catch {
    return sourcePath
  }
}
