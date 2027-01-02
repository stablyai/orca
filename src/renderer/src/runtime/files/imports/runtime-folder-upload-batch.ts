import { isAbortSignalReason } from '#shared/concurrency/abort-signal-reason'

const MAX_FILES = 4
// Overlapping files share one request timeout on a slow link; a larger file goes alone.
const MAX_BYTES = 192 * 1024

/** Uploads a folder's small files side by side; reports the failure a one-by-one upload would hit. */
export class RuntimeFolderUploadBatch {
  private readonly active = new Set<Promise<void>>()
  private activeBytes = 0
  private started = 0
  private failure: { order: number; error: unknown } | null = null
  /** Kept apart from `failure`, so a cancelled file never hides another file's real failure. */
  cancelled = false

  constructor(private readonly signal?: AbortSignal) {}

  async add(byteLength: number, upload: () => Promise<void>): Promise<void> {
    while (
      this.active.size > 0 &&
      (this.active.size >= MAX_FILES || this.activeBytes + byteLength > MAX_BYTES)
    ) {
      await Promise.race(this.active)
    }
    this.throwIfFailed()
    const order = this.started++
    this.activeBytes += byteLength
    const running = upload()
      .catch((error: unknown) => {
        if (isAbortSignalReason(this.signal, error)) {
          this.cancelled = true
        } else if (!this.failure || order < this.failure.order) {
          this.failure = { order, error }
        }
      })
      .finally(() => {
        this.activeBytes -= byteLength
        this.active.delete(running)
      })
    this.active.add(running)
  }

  throwIfFailed(): void {
    if (this.failure) {
      throw this.failure.error
    }
  }

  async settle(): Promise<void> {
    await Promise.all(this.active)
    this.throwIfFailed()
  }
}
