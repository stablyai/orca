const MAX_ACTIVE_UPLOADS = 4
const MIN_UPLOAD_WINDOW_BYTES = 64 * 1024

/** Limits how many files, and how many bytes of them, one directory upload has on the way at once. */
export class SftpUploadWindow {
  private readonly active = new Set<Promise<void>>()
  private reservedBytes = 0
  private wakeWaiter: (() => void) | undefined

  constructor(
    private readonly totalBytes: number,
    private readonly signal: AbortSignal
  ) {
    signal.addEventListener('abort', this.wake, { once: true })
  }

  /** The share of the window a file of this size gets. */
  shareFor(size: number): number {
    return Math.min(this.totalBytes, Math.max(MIN_UPLOAD_WINDOW_BYTES, size))
  }

  /** For one caller at a time; an abort ends the wait. */
  async waitForRoom(share: number): Promise<void> {
    while (this.active.size >= MAX_ACTIVE_UPLOADS || this.reservedBytes + share > this.totalBytes) {
      this.signal.throwIfAborted()
      await new Promise<void>((resolve) => {
        this.wakeWaiter = resolve
      })
    }
  }

  /** Holds `share` until `transfer`, which must not reject, settles. */
  start(share: number, transfer: () => Promise<void>): void {
    this.reservedBytes += share
    const held = transfer().finally(() => {
      this.reservedBytes -= share
      this.active.delete(held)
      this.wake()
    })
    this.active.add(held)
  }

  async allSettled(): Promise<void> {
    await Promise.all(this.active)
  }

  dispose(): void {
    this.signal.removeEventListener('abort', this.wake)
    this.wake()
  }

  private readonly wake = (): void => {
    const waiter = this.wakeWaiter
    this.wakeWaiter = undefined
    waiter?.()
  }
}
