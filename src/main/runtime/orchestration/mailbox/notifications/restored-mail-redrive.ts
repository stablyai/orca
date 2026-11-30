// Mail restored across a restart is offered to its chats a few at a time from one timer, so recovery
// never admits a pass per mailbox at once however many mailboxes are owed.

/** When a mailbox is asked: once the chat host is up, then while its chat's lease reconciles. */
export const RESTORED_MAIL_RECHECK_MS = [2_000, 10_000, 30_000, 60_000]
/** Mailboxes offered per tick, and the gap between ticks while more are due. */
export const RESTORED_MAIL_BATCH = 8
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
    for (const handle of handles) {
      if (!this.queued.has(handle)) {
        this.queued.add(handle)
        this.stages[0].push({ handle, dueAt })
      }
    }
    this.arm()
  }

  get pending(): number {
    return this.queued.size
  }

  private now(): number {
    return (this.deps.now ?? Date.now)()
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
    const next = this.next()
    if (this.timer !== undefined || !next) {
      return
    }
    const wait = next.entry.dueAt - this.now()
    this.timer = setTimeout(() => this.tick(), Math.max(RESTORED_MAIL_TICK_MS, wait))
    this.timer.unref?.()
  }

  private tick(): void {
    this.timer = undefined
    if (this.deps.stopped()) {
      for (const queue of this.stages) {
        while (queue.size > 0) {
          queue.shift()
        }
      }
      this.queued.clear()
      return
    }
    const now = this.now()
    for (let offered = 0; offered < RESTORED_MAIL_BATCH; offered++) {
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
        this.deps.deliver(entry.handle)
      }
    }
    this.arm()
  }
}
