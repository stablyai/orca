import { MAX_TIMER_DELAY_MS } from '../../shared/concurrency/timer-delay'
import type { Entry } from './bot-run-chat-close-list'

export function earliestRunChatDeadline(
  entries: Iterable<Entry>,
  delayOf: (entry: Entry) => number | null
): number | null {
  let next: number | null = null
  for (const entry of entries) {
    const ms = delayOf(entry)
    if (ms !== null && (next === null || entry.since + ms < next)) {
      next = entry.since + ms
    }
  }
  return next
}

/** Only the nearest deadline needs a timer, even with many finished runs. */
export class RunChatCloseTimer {
  private handle: ReturnType<typeof setTimeout> | undefined
  at: number | undefined

  constructor(
    private readonly now: () => number,
    private readonly sweep: () => void
  ) {}

  earlier(at: number): void {
    if (this.at === undefined || at < this.at) {
      this.set(at)
    }
  }

  set(at: number | null): void {
    if (this.at === at) {
      return
    }
    this.clear()
    if (at === null) {
      return
    }
    const handle = setTimeout(
      () => {
        if (this.handle === handle) {
          this.clear()
          this.sweep()
        }
      },
      Math.min(Math.max(0, at - this.now()), MAX_TIMER_DELAY_MS)
    )
    handle.unref?.()
    this.handle = handle
    this.at = at
  }

  clear(): void {
    clearTimeout(this.handle)
    this.handle = undefined
    this.at = undefined
  }
}
