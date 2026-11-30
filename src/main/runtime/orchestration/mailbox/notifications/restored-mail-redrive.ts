// Mail restored across a restart is offered to its chats a few at a time from one timer, so recovery
// never admits a pass per mailbox at once however many mailboxes are owed.

/** When a mailbox is asked: once the chat host is up, then while its chat's lease reconciles. */
export const RESTORED_MAIL_RECHECK_MS = [2_000, 10_000, 30_000, 60_000]
/** Mailboxes offered per tick, and the gap between ticks while more are due. */
export const RESTORED_MAIL_BATCH = 8
export const RESTORED_MAIL_TICK_MS = 500

export type RestoredChatAgent = 'running' | 'unknown' | 'none'

type Entry = { handle: string; attempt: number; dueAt: number }

export class RestoredMailRedrive {
  private queue: Entry[] = []
  private timer: ReturnType<typeof setTimeout> | undefined

  constructor(
    private readonly deps: {
      agent: (handle: string) => RestoredChatAgent
      deliver: (handle: string) => void
      stopped: () => boolean
      now?: () => number
    }
  ) {}

  start(handles: Iterable<string>): void {
    const dueAt = this.now() + RESTORED_MAIL_RECHECK_MS[0]
    const queued = new Set(this.queue.map((entry) => entry.handle))
    for (const handle of handles) {
      if (!queued.has(handle)) {
        this.queue.push({ handle, attempt: 0, dueAt })
      }
    }
    this.arm()
  }

  get pending(): number {
    return this.queue.length
  }

  private now(): number {
    return (this.deps.now ?? Date.now)()
  }

  private arm(): void {
    if (this.timer !== undefined || this.queue.length === 0) {
      return
    }
    const next = Math.min(...this.queue.map((entry) => entry.dueAt))
    this.timer = setTimeout(() => this.tick(), Math.max(RESTORED_MAIL_TICK_MS, next - this.now()))
    this.timer.unref?.()
  }

  private tick(): void {
    this.timer = undefined
    if (this.deps.stopped()) {
      this.queue = []
      return
    }
    const now = this.now()
    let offered = 0
    const later: Entry[] = []
    for (const entry of this.queue) {
      if (entry.dueAt > now || offered === RESTORED_MAIL_BATCH) {
        later.push(entry)
        continue
      }
      offered++
      const agent = this.deps.agent(entry.handle)
      if (agent === 'running') {
        this.deps.deliver(entry.handle)
      } else if (agent === 'unknown' && entry.attempt + 1 < RESTORED_MAIL_RECHECK_MS.length) {
        const attempt = entry.attempt + 1
        later.push({
          handle: entry.handle,
          attempt,
          dueAt: now + RESTORED_MAIL_RECHECK_MS[attempt]
        })
      }
    }
    this.queue = later
    this.arm()
  }
}
