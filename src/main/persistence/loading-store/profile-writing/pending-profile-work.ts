/** Join every accepted operation before closing its writer, including after an earlier failure. */
export async function drainProfileStateOperations(
  operations: Iterable<Promise<unknown> | null | undefined>
): Promise<void> {
  const settled = await Promise.allSettled(
    Array.from(operations, (operation) => Promise.resolve(operation))
  )
  for (const result of settled) {
    if (result.status === 'rejected') {
      throw result.reason
    }
  }
}

/** The saves and file work in flight, for later work to queue behind and for shutdown to drain. */
export class PendingProfileWork {
  private lastWrite: Promise<void> | null = null
  private snapshotFiles: Promise<void> | null = null
  private readonly openFlushes = new Set<Promise<void>>()

  /** Settles, never rejecting, when the newest queued write has finished. */
  get write(): Promise<void> | null {
    return this.lastWrite
  }

  /** Terminal scrollback files being written for the current sessions. */
  get snapshotFileWork(): Promise<void> | null {
    return this.snapshotFiles
  }

  get hasOpenFlush(): boolean {
    return this.openFlushes.size > 0
  }

  get flushes(): Iterable<Promise<void>> {
    return this.openFlushes
  }

  trackWrite(settled: Promise<void>): void {
    const write = settled.finally(() => {
      if (this.lastWrite === write) {
        this.lastWrite = null
      }
    })
    this.lastWrite = write
  }

  trackSnapshotFileWork(settled: Promise<void>): void {
    const work = settled.finally(() => {
      if (this.snapshotFiles === work) {
        this.snapshotFiles = null
      }
    })
    this.snapshotFiles = work
  }

  // SQL completion can admit another flush while sidecars are still pending.
  async runFlush(operation: () => Promise<void>): Promise<void> {
    let finish!: () => void
    const pending = new Promise<void>((resolve) => {
      finish = resolve
    })
    this.openFlushes.add(pending)
    try {
      await operation()
    } finally {
      // Each caller owns its result; lifecycle barriers may retry a known failed capture.
      this.openFlushes.delete(pending)
      finish()
    }
  }
}
