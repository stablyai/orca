export const STREAMED_TEXT_CHECKPOINT_MIN_GROWTH_CHARS = 1024
export const STREAMED_TEXT_CHECKPOINT_GROWTH_FACTOR = 1.5
export const STREAMED_TEXT_CHECKPOINT_MIN_INTERVAL_MS = 2_000
export const STREAMED_TEXT_CHECKPOINT_MAX_DIRTY_AGE_MS = 10_000

export function nextStreamedTextCheckpointLength(checkpointLength: number): number {
  return Math.max(
    checkpointLength + STREAMED_TEXT_CHECKPOINT_MIN_GROWTH_CHARS,
    Math.ceil(checkpointLength * STREAMED_TEXT_CHECKPOINT_GROWTH_FACTOR)
  )
}

export type StreamedTextCheckpointGateInput = {
  checkpointLength: number
  textLength: number
  lastCheckpointAt: number | undefined
  dirtySince: number | undefined
  now: number
  maxDirtyAgeMs?: number
}

/** 0 means persist now; positive ms means defer until growth cooldown or max dirty age; null means nothing unsaved. */
export function streamedTextCheckpointDelayMs(
  input: StreamedTextCheckpointGateInput
): number | null {
  if (input.checkpointLength <= 0) {
    return 0
  }
  if (input.textLength <= input.checkpointLength) {
    return null
  }
  const maxDirtyAgeMs = input.maxDirtyAgeMs ?? STREAMED_TEXT_CHECKPOINT_MAX_DIRTY_AGE_MS
  const dirtyAge = input.dirtySince === undefined ? 0 : input.now - input.dirtySince
  const maxAgeDelay =
    input.dirtySince === undefined
      ? maxDirtyAgeMs
      : dirtyAge < 0 || dirtyAge >= maxDirtyAgeMs
        ? 0
        : maxDirtyAgeMs - dirtyAge
  if (input.textLength < nextStreamedTextCheckpointLength(input.checkpointLength)) {
    return maxAgeDelay
  }
  if (input.lastCheckpointAt === undefined) {
    return 0
  }
  const elapsed = input.now - input.lastCheckpointAt
  const growthDelay =
    elapsed < 0 || elapsed >= STREAMED_TEXT_CHECKPOINT_MIN_INTERVAL_MS
      ? 0
      : STREAMED_TEXT_CHECKPOINT_MIN_INTERVAL_MS - elapsed
  return Math.min(growthDelay, maxAgeDelay)
}

export function defaultStreamedTextCheckpointSchedule(run: () => void, ms: number): () => void {
  const timer = setTimeout(run, ms)
  timer.unref?.()
  return () => clearTimeout(timer)
}

/** Shared single-timer trailing-edge cooldown scheduler for checkpoints gated only by the min interval. */
export class StreamedTextCheckpointCooldown {
  private readonly deadlines = new Map<string, number>()
  private cancelTimer: (() => void) | null = null
  private scheduledAt: number | null = null

  constructor(
    private readonly schedule: (run: () => void, ms: number) => () => void,
    private readonly now: () => number,
    private readonly onDue: (key: string) => void
  ) {}

  defer(key: string, delayMs: number): void {
    const dueAt = this.now() + Math.max(1, delayMs)
    const existing = this.deadlines.get(key)
    if (existing !== undefined && existing <= dueAt) {
      return
    }
    this.deadlines.set(key, dueAt)
    this.reschedule()
  }

  forget(key: string): void {
    if (!this.deadlines.delete(key)) {
      return
    }
    if (this.deadlines.size === 0) {
      this.clearTimer()
    }
  }

  dispose(): void {
    this.deadlines.clear()
    this.clearTimer()
  }

  private clearTimer(): void {
    this.cancelTimer?.()
    this.cancelTimer = null
    this.scheduledAt = null
  }

  private reschedule(): void {
    let earliest = Infinity
    for (const dueAt of this.deadlines.values()) {
      if (dueAt < earliest) {
        earliest = dueAt
      }
    }
    if (!Number.isFinite(earliest)) {
      this.clearTimer()
      return
    }
    if (this.scheduledAt !== null && this.scheduledAt <= earliest) {
      return
    }
    this.clearTimer()
    this.scheduledAt = earliest
    const waitMs = Math.max(1, Math.ceil(earliest - this.now()))
    this.cancelTimer = this.schedule(() => {
      this.cancelTimer = null
      this.scheduledAt = null
      this.drain()
    }, waitMs)
  }

  private drain(): void {
    const now = this.now()
    const due: string[] = []
    for (const [key, dueAt] of this.deadlines) {
      if (dueAt <= now) {
        due.push(key)
      }
    }
    for (const key of due) {
      this.deadlines.delete(key)
      this.onDue(key)
    }
    this.reschedule()
  }
}

/** Tracks per-stream checkpoint lengths, timestamps, and trailing cooldown timers. */
export class StreamedTextCheckpointTracker {
  readonly lengths = new Map<string, number>()
  private readonly times = new Map<string, number>()
  private readonly dirtySince = new Map<string, number>()
  private readonly now: () => number
  private readonly cooldown: StreamedTextCheckpointCooldown

  constructor(deps: {
    schedule?: (run: () => void, ms: number) => () => void
    now?: () => number
    onDue: (key: string) => void
  }) {
    this.now = deps.now ?? (() => performance.now())
    this.cooldown = new StreamedTextCheckpointCooldown(
      deps.schedule ?? defaultStreamedTextCheckpointSchedule,
      this.now,
      deps.onDue
    )
  }

  noteDirty(key: string): void {
    if ((this.lengths.get(key) ?? 0) > 0 && !this.dirtySince.has(key)) {
      this.dirtySince.set(key, this.now())
    }
  }

  shouldPersist(key: string, textLength: number, maxDirtyAgeMs?: number): boolean {
    const checkpointLength = this.lengths.get(key) ?? 0
    const now = this.now()
    if (checkpointLength > 0 && textLength > checkpointLength && !this.dirtySince.has(key)) {
      this.dirtySince.set(key, now)
    }
    const delayMs = streamedTextCheckpointDelayMs({
      checkpointLength,
      textLength,
      lastCheckpointAt: this.times.get(key),
      dirtySince: this.dirtySince.get(key),
      now,
      ...(maxDirtyAgeMs === undefined ? {} : { maxDirtyAgeMs })
    })
    if (delayMs === 0) {
      this.cooldown.forget(key)
      return true
    }
    if (delayMs !== null) {
      this.cooldown.defer(key, delayMs)
    }
    return false
  }

  markPersisted(key: string, length: number): void {
    this.lengths.set(key, length)
    this.times.set(key, this.now())
    this.dirtySince.delete(key)
    this.cooldown.forget(key)
  }

  forget(key: string): void {
    this.lengths.delete(key)
    this.times.delete(key)
    this.dirtySince.delete(key)
    this.cooldown.forget(key)
  }

  dispose(): void {
    this.cooldown.dispose()
    this.lengths.clear()
    this.times.clear()
    this.dirtySince.clear()
  }
}
