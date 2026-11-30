// Mail restored across a restart is offered to its chats a few at a time from one timer, so recovery
// never admits a pass per mailbox at once however many mailboxes are owed.

/** When a mailbox is asked: once the chat host is up, then while its chat's lease reconciles. */
export const RESTORED_MAIL_RECHECK_MS = [2_000, 10_000, 30_000, 60_000]
/** Mailboxes offered per tick, max unfinished deliveries, and the gap between ticks while more are due. */
export const RESTORED_MAIL_BATCH = 8
export const RESTORED_MAIL_MAX_IN_FLIGHT = RESTORED_MAIL_BATCH
export const RESTORED_MAIL_TICK_MS = 500

export type RestoredChatAgent = 'running' | 'unknown' | 'none'

type Entry = { handle: string; dueAt: number }

/** Mailboxes waiting for one recheck stage, oldest first: one stage adds a fixed delay, so each stays in
 *  due order and a tick reads only its heads. */
class StageQueue {
  private entries: Entry[] = []
  private head = 0

  push(entry: Entry): void {
    this.entries.push(entry)
  }

  peek(): Entry | undefined {
    return this.entries[this.head]
  }

  shift(): Entry | undefined {
    const entry = this.entries[this.head++]
    if (this.head === this.entries.length) {
      this.entries = []
      this.head = 0
    }
    return entry
  }

  get size(): number {
    return this.entries.length - this.head
  }
}

export class RestoredMailRedrive {
  private readonly stages = RESTORED_MAIL_RECHECK_MS.map(() => new StageQueue())
  private readonly queued = new Set<string>()
  private readonly inFlight = new Set<string>()
  private timer: ReturnType<typeof setTimeout> | undefined

  constructor(
    private readonly deps: {
      agent: (handle: string) => RestoredChatAgent
      deliver: (handle: string) => void | Promise<void>
      stopped: () => boolean
      now?: () => number
    }
  ) {}

  start(handles: Iterable<string>): void {
    if (this.deps.stopped()) {
      return
    }
    const dueAt = this.now() + RESTORED_MAIL_RECHECK_MS[0]
    for (const handle of handles) {
      if (!this.queued.has(handle) && !this.inFlight.has(handle)) {
        this.queued.add(handle)
        this.stages[0].push({ handle, dueAt })
      }
    }
    this.arm()
  }

  stop(): void {
    this.clearPending()
  }

  get pending(): number {
    return this.queued.size + this.inFlight.size
  }

  get active(): number {
    return this.inFlight.size
  }

  private now(): number {
    return (this.deps.now ?? Date.now)()
  }

  private clearPending(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer)
      this.timer = undefined
    }
    for (const queue of this.stages) {
      while (queue.size > 0) {
        queue.shift()
      }
    }
    this.queued.clear()
  }

  /** The stage whose oldest mailbox is due first, and that mailbox. */
  private next(): { stage: number; entry: Entry } | null {
    let next: { stage: number; entry: Entry } | null = null
    for (const [stage, queue] of this.stages.entries()) {
      const entry = queue.peek()
      if (entry && (!next || entry.dueAt < next.entry.dueAt)) {
        next = { stage, entry }
      }
    }
    return next
  }

  private arm(): void {
    if (
      this.timer !== undefined ||
      this.deps.stopped() ||
      this.inFlight.size >= RESTORED_MAIL_MAX_IN_FLIGHT
    ) {
      return
    }
    const next = this.next()
    if (!next) {
      return
    }
    const wait = next.entry.dueAt - this.now()
    this.timer = setTimeout(() => this.tick(), Math.max(RESTORED_MAIL_TICK_MS, wait))
    this.timer.unref?.()
  }

  private launch(handle: string): void {
    this.inFlight.add(handle)
    let result: void | Promise<void>
    try {
      result = this.deps.deliver(handle)
    } catch {
      this.finish(handle)
      return
    }
    if (result && typeof result.then === 'function') {
      void Promise.resolve(result)
        .catch(() => undefined)
        .finally(() => this.finish(handle))
      return
    }
    this.finish(handle)
  }

  private finish(handle: string): void {
    this.inFlight.delete(handle)
    if (this.deps.stopped()) {
      this.clearPending()
      return
    }
    this.arm()
  }

  private tick(): void {
    this.timer = undefined
    if (this.deps.stopped()) {
      this.clearPending()
      return
    }
    const now = this.now()
    for (
      let offered = 0;
      offered < RESTORED_MAIL_BATCH && this.inFlight.size < RESTORED_MAIL_MAX_IN_FLIGHT;
      offered++
    ) {
      const next = this.next()
      if (!next || next.entry.dueAt > now) {
        break
      }
      const { stage, entry } = next
      this.stages[stage].shift()
      const agent = this.deps.agent(entry.handle)
      if (agent === 'unknown' && stage + 1 < this.stages.length) {
        this.stages[stage + 1].push({
          handle: entry.handle,
          dueAt: now + RESTORED_MAIL_RECHECK_MS[stage + 1]
        })
        continue
      }
      this.queued.delete(entry.handle)
      if (agent === 'running') {
        this.launch(entry.handle)
      }
    }
    this.arm()
  }
}
