import { lstat, statfs } from 'node:fs/promises'
import path from 'node:path'
import { mapWithConcurrency } from '../../../shared/concurrency/map-with-concurrency'
import { isDiskAlmostFull } from '../../../shared/diagnostics/perf-notice-signals'

const MAX_CONCURRENT_STATS = 16

export class CheckpointDiskSpaceError extends Error {
  constructor() {
    super('too little or unknown free disk space to stage the workspace files')
    this.name = 'CheckpointDiskSpaceError'
  }
}

/** Rejects when copies of the files about to be hashed, compressed at best, would fill the disk or its free space is unknown. */
export const diskSpaceCheck =
  (objects: string, topLevel: string, signal?: AbortSignal) =>
  async (paths: readonly string[]): Promise<void> => {
    const sizes = await mapWithConcurrency(paths, MAX_CONCURRENT_STATS, async (file) => {
      signal?.throwIfAborted()
      return lstat(path.join(topLevel, file)).then(
        (info) => info.size,
        () => 0
      )
    })
    const needed = sizes.reduce((total, size) => total + size, 0)
    const volume = await statfs(objects).catch(() => null)
    if (
      !volume?.blocks ||
      isDiskAlmostFull({
        freeBytes: volume.bavail * volume.bsize - needed,
        totalBytes: volume.blocks * volume.bsize
      })
    ) {
      throw new CheckpointDiskSpaceError()
    }
  }
