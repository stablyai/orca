import { lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'

/** Sums the sizes of every file under `path`, without following symlinks; unreadable entries count as 0. */
export async function directoryBytes(path: string): Promise<number> {
  let total = 0
  for (const entry of await readdir(path, { withFileTypes: true }).catch(() => [])) {
    const child = join(path, entry.name)
    total += entry.isDirectory()
      ? await directoryBytes(child)
      : await lstat(child).then(
          (stat) => stat.size,
          () => 0
        )
  }
  return total
}
