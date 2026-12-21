import { lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { mapWithConcurrency } from '../../../shared/concurrency/map-with-concurrency'

const DIRECTORY_BYTES_CONCURRENCY = 16

/** Sums the sizes of every file under `path`, without following symlinks; unreadable entries count as 0. */
export async function directoryBytes(path: string): Promise<number> {
  let total = 0
  const dirs = [path]
  while (dirs.length > 0) {
    const batch = dirs.splice(0)
    const files: string[] = []
    const listings = await mapWithConcurrency(batch, DIRECTORY_BYTES_CONCURRENCY, (dir) =>
      readdir(dir, { withFileTypes: true }).catch(() => [])
    )
    for (let i = 0; i < batch.length; i += 1) {
      const dir = batch[i]
      for (const entry of listings[i]) {
        const child = join(dir, entry.name)
        if (entry.isDirectory()) {
          dirs.push(child)
        } else {
          files.push(child)
        }
      }
    }
    const sizes = await mapWithConcurrency(files, DIRECTORY_BYTES_CONCURRENCY, (file) =>
      lstat(file).then(
        (stat) => stat.size,
        () => 0
      )
    )
    for (const size of sizes) {
      total += size
    }
  }
  return total
}
