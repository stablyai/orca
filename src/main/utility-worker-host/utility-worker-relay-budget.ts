import { performance } from 'node:perf_hooks'

/** A reply main can't make room for within this long fails its worker instead of growing main. */
export const UTILITY_WORKER_RELAY_HOLD_LIMIT_MS = 60_000
/** Names the failure of a held reply, which says nothing about whether the worker could load. */
export const UTILITY_WORKER_RELAY_EXPIRED = 'UtilityWorkerRelayExpired'

type Held = {
  id: number
  since: number
  bytes: Uint8Array
  /** The worker's error or exit, sent right after this reply so main sees them in order. */
  followers: (() => void)[]
}

type HeldQueue = { items: (Held | undefined)[]; head: number }

/**
 * Holds serialized worker replies in the utility process, outside main's heap, while main has more
 * than the budget delivered but not yet consumed. A reply over the whole budget goes alone. A
 * worker's first message (a reader's ready) never waits, so startup can't hang on another
 * worker's unconsumed replies.
 */
export class UtilityWorkerRelayBudget {
  private limit = Infinity
  private outstanding = 0
  private nextSeq = 0
  private readonly charged = new Map<number, { id: number; bytes: number }>()
  private readonly workerLimit = new Map<number, number>()
  private readonly workerOutstanding = new Map<number, number>()
  private readonly held: Held[] = []
  private readonly workerHeld = new Map<number, HeldQueue>()
  private readonly started = new Set<number>()
  /** Workers whose held reply expired: anything they post after the failure is dropped. */
  private readonly failed = new Set<number>()
  private timer?: ReturnType<typeof setTimeout>
  private timerSince?: number

  constructor(
    private readonly relay: (id: number, bytes: Uint8Array, seq?: number) => void,
    private readonly expire: (id: number) => void,
    private readonly now = () => performance.now()
  ) {}

  setLimit(bytes: number): void {
    this.limit = bytes
  }

  /** Caps one worker's unconsumed replies without metering unbudgeted siblings in the same host. */
  setWorkerLimit(id: number, bytes: number): void {
    if (Number.isFinite(bytes)) {
      this.workerLimit.set(id, bytes)
    }
  }

  offer(id: number, bytes: Uint8Array): void {
    if (this.failed.has(id)) {
      return
    }
    if (this.limit === Infinity && !this.workerLimit.has(id)) {
      this.relay(id, bytes)
      return
    }
    if (!this.started.has(id)) {
      this.started.add(id)
      this.send(id, bytes)
      return
    }
    const entry: Held = { id, bytes, since: this.now(), followers: [] }
    if (this.limit === Infinity) {
      let queue = this.workerHeld.get(id)
      if (!queue) {
        queue = { items: [], head: 0 }
        this.workerHeld.set(id, queue)
      }
      queue.items.push(entry)
      this.pumpWorker(id)
      return
    }
    this.held.push(entry)
    this.pumpHost()
  }

  /** Sends after the worker's own held replies, never behind another worker's; never charged. */
  after(id: number, send: () => void): void {
    const queue = this.workerHeld.get(id)
    let last: Held | undefined
    if (queue && queue.head < queue.items.length) {
      last = queue.items.at(-1)
    } else {
      for (let i = this.held.length - 1; i >= 0; i -= 1) {
        const entry = this.held[i]
        if (entry.id === id) {
          last = entry
          break
        }
      }
    }
    if (last) {
      last.followers.push(send)
    } else {
      send()
    }
  }

  /** The worker's exit was sent; nothing more comes from it. */
  forget(id: number): void {
    this.started.delete(id)
    this.failed.delete(id)
    this.workerLimit.delete(id)
  }

  /** No one can read this worker's replies any more: its held and unacked ones stop counting. */
  release(id: number): void {
    this.failed.add(id)
    this.workerLimit.delete(id)
    this.workerOutstanding.delete(id)
    for (const [seq, charge] of this.charged) {
      if (charge.id === id) {
        this.charged.delete(seq)
        this.outstanding -= charge.bytes
      }
    }
    this.dropHeld(id)
    if (this.limit < Infinity) {
      this.pumpHost()
    } else {
      this.armExpiry()
    }
  }

  /** Main consumed a delivered reply; a repeated or unknown ack changes nothing. */
  ack(seq: number): void {
    const charge = this.charged.get(seq)
    if (!charge) {
      return
    }
    this.charged.delete(seq)
    this.uncharge(charge)
    if (this.limit === Infinity) {
      this.pumpWorker(charge.id)
    } else {
      this.pumpHost()
    }
  }

  /** Main consumed a batch of delivered replies; release all charges before pumping once. */
  ackBatch(seqs: readonly number[]): void {
    let freed = false
    let freedWorkers: Set<number> | undefined
    for (const seq of seqs) {
      const charge = this.charged.get(seq)
      if (!charge) {
        continue
      }
      this.charged.delete(seq)
      this.uncharge(charge)
      freed = true
      if (this.limit === Infinity) {
        ;(freedWorkers ??= new Set()).add(charge.id)
      }
    }
    if (!freed) {
      return
    }
    if (freedWorkers) {
      for (const id of freedWorkers) {
        this.pumpWorker(id)
      }
    } else {
      this.pumpHost()
    }
  }

  private uncharge(charge: { id: number; bytes: number }): void {
    this.outstanding -= charge.bytes
    const workerOut = this.workerOutstanding.get(charge.id)
    if (workerOut !== undefined) {
      const next = workerOut - charge.bytes
      if (next <= 0) {
        this.workerOutstanding.delete(charge.id)
      } else {
        this.workerOutstanding.set(charge.id, next)
      }
    }
  }

  private send(id: number, bytes: Uint8Array): void {
    const seq = ++this.nextSeq
    this.charged.set(seq, { id, bytes: bytes.byteLength })
    this.outstanding += bytes.byteLength
    if (this.workerLimit.has(id)) {
      this.workerOutstanding.set(id, (this.workerOutstanding.get(id) ?? 0) + bytes.byteLength)
    }
    this.relay(id, bytes, seq)
  }

  /** A failed worker's held replies go with it; delivered ones stay charged until main acks. */
  private drop(id: number): void {
    this.failed.add(id)
    this.dropHeld(id)
    if (this.limit < Infinity) {
      this.pumpHost()
    } else {
      this.armExpiry()
    }
  }

  /** The worker's queued error or exit still runs, in order, after its replies are dropped. */
  private dropHeld(id: number): void {
    const queue = this.workerHeld.get(id)
    if (queue) {
      this.workerHeld.delete(id)
      for (let i = queue.head; i < queue.items.length; i += 1) {
        const entry = queue.items[i]
        queue.items[i] = undefined
        if (entry) {
          for (const send of entry.followers) {
            send()
          }
        }
      }
    }
    if (this.held.length === 0) {
      return
    }
    let write = 0
    let dropped: Held[] | undefined
    for (let i = 0; i < this.held.length; i += 1) {
      const entry = this.held[i]
      if (entry.id === id) {
        if (entry.followers.length > 0) {
          ;(dropped ??= []).push(entry)
        }
      } else {
        this.held[write++] = entry
      }
    }
    this.held.length = write
    if (dropped) {
      for (const entry of dropped) {
        for (const send of entry.followers) {
          send()
        }
      }
    }
  }

  private pumpHost(): void {
    while (this.held.length > 0) {
      const next = this.held[0]!
      if (this.outstanding > 0 && this.outstanding + next.bytes.byteLength > this.limit) {
        break
      }
      this.held.shift()
      this.send(next.id, next.bytes)
      for (const send of next.followers) {
        send()
      }
    }
    this.armExpiry()
  }

  private pumpWorker(id: number): void {
    const queue = this.workerHeld.get(id)
    if (!queue) {
      return
    }
    const limit = this.workerLimit.get(id) ?? Infinity
    while (this.workerHeld.get(id) === queue && queue.head < queue.items.length) {
      const next = queue.items[queue.head]
      if (!next) {
        queue.head += 1
        continue
      }
      const workerOut = this.workerOutstanding.get(id) ?? 0
      if (workerOut > 0 && workerOut + next.bytes.byteLength > limit) {
        break
      }
      queue.items[queue.head] = undefined
      queue.head += 1
      this.send(next.id, next.bytes)
      for (const send of next.followers) {
        send()
      }
    }
    if (this.workerHeld.get(id) === queue) {
      if (queue.head >= queue.items.length) {
        this.workerHeld.delete(id)
      } else if (queue.head > 64 && queue.head * 2 >= queue.items.length) {
        queue.items = queue.items.slice(queue.head)
        queue.head = 0
      }
    }
    this.armExpiry()
  }

  private oldestHeld(): Held | undefined {
    let oldest = this.held[0]
    for (const queue of this.workerHeld.values()) {
      const head = queue.items[queue.head]
      if (head && (!oldest || head.since < oldest.since)) {
        oldest = head
      }
    }
    return oldest
  }

  private armExpiry(): void {
    const head = this.oldestHeld()
    if (!head) {
      clearTimeout(this.timer)
      this.timer = undefined
      this.timerSince = undefined
      return
    }
    if (this.timer && this.timerSince === head.since) {
      return
    }
    clearTimeout(this.timer)
    this.timerSince = head.since
    this.timer = setTimeout(
      () => {
        this.timer = undefined
        this.timerSince = undefined
        const oldest = this.oldestHeld()
        if (oldest && this.now() - oldest.since >= UTILITY_WORKER_RELAY_HOLD_LIMIT_MS) {
          // The error goes first: dropping sends whatever the worker queued behind its replies.
          this.expire(oldest.id)
          this.drop(oldest.id)
        } else {
          this.armExpiry()
        }
      },
      Math.max(0, head.since + UTILITY_WORKER_RELAY_HOLD_LIMIT_MS - this.now())
    )
  }
}
