import type { ProfileStateWriteWorkerClient } from './profile-state-writer-worker-client'

const SHORT_REOPEN_EXTENSION_THRESHOLD = 2

export class ProfileStateIdleWriterStop {
  private timer: ReturnType<typeof setTimeout> | undefined
  private lastIdleStopAt: number | undefined
  private consecutiveShortReopens = 0
  private extendedDelayMs: number | undefined

  constructor(
    private readonly options: {
      delay: () => number | undefined
      maxDelay?: () => number | undefined
      now?: () => number
      getWriter: () => ProfileStateWriteWorkerClient | null
      shouldSchedule: () => boolean
      stop: (writer: ProfileStateWriteWorkerClient) => void
    }
  ) {}

  get pending(): boolean {
    return this.timer !== undefined
  }

  effectiveDelayMs(): number | undefined {
    const base = this.options.delay()
    if (base === undefined) {
      return undefined
    }
    const max = this.options.maxDelay?.()
    if (max === undefined || max <= base) {
      return base
    }
    return this.extendedDelayMs !== undefined
      ? Math.min(max, Math.max(base, this.extendedDelayMs))
      : base
  }

  recordIdleStop(): void {
    this.lastIdleStopAt = (this.options.now ?? Date.now)()
  }

  recordReopen(): void {
    const stoppedAt = this.lastIdleStopAt
    this.lastIdleStopAt = undefined
    if (stoppedAt === undefined) {
      return
    }
    const base = this.options.delay()
    const max = this.options.maxDelay?.()
    if (base === undefined || max === undefined || max <= base) {
      return
    }
    const stoppedForMs = Math.max(0, (this.options.now ?? Date.now)() - stoppedAt)
    const shortReopenWindowMs = max - base
    if (stoppedForMs <= shortReopenWindowMs) {
      this.consecutiveShortReopens += 1
      if (this.consecutiveShortReopens >= SHORT_REOPEN_EXTENSION_THRESHOLD) {
        this.extendedDelayMs = max
      }
    } else {
      // Sustained idle past the burst window restores fast reclamation for future idle periods.
      this.consecutiveShortReopens = 0
      this.extendedDelayMs = undefined
    }
  }

  scheduleAfterReady(): void {
    void this.options.getWriter()?.ready.then(
      () => this.schedule(),
      () => {}
    )
  }

  schedule(): void {
    const delay = this.effectiveDelayMs()
    if (
      delay === undefined ||
      this.timer ||
      this.options.shouldSchedule() ||
      !this.options.getWriter()
    ) {
      return
    }
    this.timer = setTimeout(() => {
      this.timer = undefined
      const writer = this.options.getWriter()
      if (writer) {
        this.options.stop(writer)
      }
    }, delay)
    this.timer.unref?.()
  }

  cancel(): void {
    clearTimeout(this.timer)
    this.timer = undefined
  }

  close(
    writer: ProfileStateWriteWorkerClient,
    canStop: () => boolean,
    onClosed: (revision: number) => void
  ): Promise<void> | undefined {
    return closeIdleProfileStateWriter(writer, canStop, onClosed)
  }
}

export function closeIdleProfileStateWriter(
  writer: ProfileStateWriteWorkerClient,
  canStop: () => boolean,
  onClosed: (revision: number) => void
): Promise<void> | undefined {
  if (!canStop()) {
    return undefined
  }
  let revision: number
  try {
    writer.assertWritable()
    revision = writer.acknowledgedRevision
  } catch {
    return undefined
  }
  return writer.close({ compactOnClose: false }).then(
    () => onClosed(revision),
    () => onClosed(revision)
  )
}
