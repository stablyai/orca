import { lstat, open, readFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'

export async function recordTemporaryArchiveRestore(
  archive: string,
  destination: string
): Promise<void> {
  const handle = await open(join(archive, 'restored-paths.jsonl'), 'a', 0o600)
  try {
    await handle.writeFile(`${JSON.stringify(destination)}\n`)
    await handle.sync()
  } finally {
    await handle.close()
  }
}

export async function temporaryArchiveRestoredRoots(archive: string): Promise<string[]> {
  const path = join(archive, 'restored-paths.jsonl')
  const info = await lstat(path).catch(() => null)
  if (!info) {
    return []
  }
  if (!info.isFile() || info.isSymbolicLink() || info.size > 1024 * 1024) {
    throw new Error('Archive restoration leases cannot be verified')
  }
  const roots = new Set<string>()
  for (const line of (await readFile(path, 'utf8')).split('\n').filter(Boolean)) {
    const value: unknown = JSON.parse(line)
    if (typeof value !== 'string' || !isAbsolute(value)) {
      throw new Error('Invalid archive restoration lease')
    }
    const current = await lstat(value).catch(() => null)
    if (current?.isDirectory() && !current.isSymbolicLink()) {
      roots.add(value)
    }
  }
  return [...roots]
}
