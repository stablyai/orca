import type { ProfileStateWriteWorkerClient } from './profile-state-writer-worker-client'

const SHORT_REOPEN_EXTENSION_THRESHOLD = 2

export class ProfileStateIdleWriterStop {
  private timer: ReturnType<typeof setTimeout> | undefined
  private idleSinceAt: number | undefined
  private lastIdleActivityAt: number | undefined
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
    const now = (this.options.now ?? Date.now)()
    this.lastIdleActivityAt = this.idleSinceAt ?? Math.max(0, now - (this.effectiveDelayMs() ?? 0))
    this.idleSinceAt = undefined
  }

  recordReopen(): void {
    const lastActivityAt = this.lastIdleActivityAt
    this.lastIdleActivityAt = undefined
    if (lastActivityAt === undefined) {
      return
    }
    const base = this.options.delay()
    const max = this.options.maxDelay?.()
    if (base === undefined || max === undefined || max <= base) {
      return
    }
    const elapsedSinceLastActivityMs = Math.max(
      0,
      (this.options.now ?? Date.now)() - lastActivityAt
    )
    if (elapsedSinceLastActivityMs <= max) {
      this.consecutiveShortReopens += 1
      if (this.consecutiveShortReopens >= SHORT_REOPEN_EXTENSION_THRESHOLD) {
        this.extendedDelayMs = max
      }
    } else {
      // Spacing past maxDelayMs decays back to fast reclamation for future idle periods.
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
    this.idleSinceAt = (this.options.now ?? Date.now)()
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
    this.idleSinceAt = undefined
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
