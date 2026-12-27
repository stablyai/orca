import { mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import {
  durableWriteTempPath,
  removeStaleDurableWriteTempFiles,
  writeFileDurableIfCurrent,
  type DurableFilePayload
} from '../../filesystem/durable-file-write'

const STALE_WRITE_TEMP_AGE_MS = 60_000

// Serialize durable writes per store and skip superseded snapshots.
export class UsageCacheSnapshotWriter {
  private generation = 0
  private pending: Promise<void> = Promise.resolve()
  private cleanedStaleTemps = false
  private latest: Promise<void> = Promise.resolve()

  constructor(
    private readonly logTag: string,
    private readonly resolveFile: () => string
  ) {}

  /** `serialize` runs only if this snapshot is still the newest one when its turn comes. */
  write(serialize: () => DurableFilePayload): Promise<void> {
    const generation = ++this.generation
    const write = this.pending.then(async () => {
      // Reclaim crash-orphaned temp files before the first write without touching disk when idle.
      if (!this.cleanedStaleTemps) {
        this.cleanedStaleTemps = true
        await removeStaleDurableWriteTempFiles(this.resolveFile(), {
          minimumAgeMs: STALE_WRITE_TEMP_AGE_MS
        })
      }
      return this.commit(generation, serialize)
    })
    // Keep the queue usable after failure; the caller still receives the rejection.
    this.pending = write.catch((error: unknown) => {
      console.error(`${this.logTag} Failed to persist usage cache:`, error)
    })
    this.latest = write
    return write
  }

  /** Waits until no newer snapshot is outstanding; rejects if that final write fails. */
  async latestCommitted(): Promise<void> {
    let awaited: Promise<void>
    do {
      awaited = this.latest
      // A failure that was itself superseded is decided by its replacement.
      await awaited.catch((error: unknown) => {
        if (awaited === this.latest) {
          throw error
        }
      })
    } while (awaited !== this.latest)
  }

  /** Never rejects; queued failures are already logged. */
  flush(): Promise<void> {
    return this.pending
  }

  private async commit(generation: number, serialize: () => DurableFilePayload): Promise<void> {
    if (generation !== this.generation) {
      return
    }
    // Defer expensive synchronous serialization until we know this snapshot is still current.
    const payload = serialize()
    const usageFile = this.resolveFile()
    await mkdir(dirname(usageFile), { recursive: true }).catch(() => {})
    await writeFileDurableIfCurrent(
      durableWriteTempPath(usageFile),
      usageFile,
      payload,
      () => generation === this.generation,
      // Usage caches hold session ids and project paths.
      0o600
    )
  }
}
