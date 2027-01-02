import { awakeNow } from '../../../power/awake-clock'
import type { CodexAppServerConnection } from '../codex-app-server-connection-types'

/** Frames all paused chats on one server may hold in Orca before the server itself waits. */
const CODEX_SHARED_SERVER_BACKLOG_BYTES = 32 * 1024 * 1024
/** How long a waiting chat gives the chats holding the backlog to make progress before they're
 *  dropped; well inside a Stop's 5 s interrupt timeout. */
const CODEX_SHARED_SERVER_SHED_GRACE_MS = 1_500
/** However steady its progress, a backlog holds a waiting chat no longer than this: inside a
 *  Stop's 5 s interrupt timeout, so a co-tenant's Stop is never failed by it. */
const MAX_SHED_GRACE_MS = 4_500

type BacklogLease = {
  /** Owed a reply or a running turn's frames, or cleaning up: a paused reader would stall it. */
  readonly waiting: boolean
  /** Can take frames now (not paused, not leaving). */
  readonly reading: boolean
  /** Drops this chat's queue and ends it alone; it reconnects on its next send. */
  shed: () => void
}

const takesFrames = (lease: BacklogLease): boolean => lease.reading || lease.waiting
const isWaiting = (lease: BacklogLease): boolean => lease.waiting

/** Bytes queued by the paused chats on one server, bounded however many chats stall. Past the
 *  budget the shared reader pauses, so Codex waits as it would on a dedicated chat's pipe. With
 *  every chat paused (a journal stall) that is all: nothing is dropped. If a chat needs the server
 *  meanwhile, the chats holding the backlog get a short grace to catch up, then are dropped,
 *  largest first, so one laggard can't stall the rest. */
export class CodexSharedServerBacklog {
  private readonly bytes = new Map<BacklogLease, number>()
  /** Chats that said they wait, including ones cleaning up after they left the server's set. */
  private readonly waiters = new Set<BacklogLease>()
  private total = 0
  private pausedTotalMs = 0
  private pausedSince: number | null = null
  private shedding = false
  private grace: ReturnType<typeof setTimeout> | undefined
  private graceFrom = 0
  /** When the current wait began; null while nobody waits on the backlog. */
  private graceSince: number | null = null
  /** The chat each test last matched, checked first so a queued frame doesn't walk every chat;
   *  weakly held, so a chat that closed isn't kept alive by it. */
  private readonly witnesses = new Map<(lease: BacklogLease) => boolean, WeakRef<BacklogLease>>()

  constructor(
    private readonly reader: () => Pick<
      CodexAppServerConnection,
      'pauseReading' | 'resumeReading'
    > | null,
    private readonly leases: ReadonlySet<BacklogLease>
  ) {}

  /** A chat's queue grew or shrank, or it may have started waiting (delta 0). */
  change(lease: BacklogLease, deltaBytes: number): void {
    if (deltaBytes !== 0) {
      const held = (this.bytes.get(lease) ?? 0) + deltaBytes
      if (held > 0) {
        this.bytes.set(lease, held)
      } else {
        this.bytes.delete(lease)
      }
      this.total += deltaBytes
    }
    if (lease.waiting) {
      this.waiters.add(lease)
    } else {
      this.waiters.delete(lease)
    }
    if (!this.shedding) {
      this.settle(false)
    }
  }

  pausedMs(): number {
    return this.pausedTotalMs + (this.pausedSince === null ? 0 : awakeNow() - this.pausedSince)
  }

  dispose(): void {
    this.clearGrace()
    this.bytes.clear()
    this.waiters.clear()
    this.witnesses.clear()
    this.total = 0
    this.setPaused(false, false)
  }

  private settle(graceOver: boolean): void {
    const half = CODEX_SHARED_SERVER_BACKLOG_BYTES / 2
    // No chat can take a frame and none waits on one: Codex holds the rest, as on a paused pipe.
    const stalled =
      this.total > 0 && this.waiters.size === 0 && !this.anyLease(takesFrames, this.leases)
    if (stalled) {
      this.setPaused(true)
    }
    if (this.total > (this.pausedSince !== null ? half : CODEX_SHARED_SERVER_BACKLOG_BYTES)) {
      this.setPaused(true)
      if (this.anyLease(isWaiting, this.leases, this.waiters)) {
        // A grace that saw the backlog shrink starts over, up to a cap: catching up isn't stalling.
        const now = Date.now()
        this.graceSince ??= now
        const left = MAX_SHED_GRACE_MS - (now - this.graceSince)
        if (graceOver && (this.total >= this.graceFrom || left <= 0)) {
          this.shedUntil(half)
        } else if (!this.grace) {
          this.graceFrom = this.total
          this.grace = setTimeout(
            () => {
              this.grace = undefined
              this.settle(true)
            },
            Math.max(0, Math.min(CODEX_SHARED_SERVER_SHED_GRACE_MS, left))
          )
        }
      } else {
        // Nobody waits any more; a later waiter starts its own grace.
        this.clearGrace()
      }
    }
    if (this.total <= half) {
      this.clearGrace()
      if (!stalled) {
        this.setPaused(false)
      }
    }
  }

  private clearGrace(): void {
    clearTimeout(this.grace)
    this.grace = undefined
    this.graceSince = null
  }

  private anyLease(
    test: (lease: BacklogLease) => boolean,
    ...groups: ReadonlySet<BacklogLease>[]
  ): boolean {
    const witness = this.witnesses.get(test)?.deref()
    if (witness && test(witness) && groups.some((group) => group.has(witness))) {
      return true
    }
    for (const group of groups) {
      for (const lease of group) {
        if (test(lease)) {
          this.witnesses.set(test, new WeakRef(lease))
          return true
        }
      }
    }
    this.witnesses.delete(test)
    return false
  }

  private setPaused(paused: boolean, notifyReader = true): void {
    if (paused && this.pausedSince === null) {
      this.pausedSince = awakeNow()
      this.reader()?.pauseReading?.()
    } else if (!paused && this.pausedSince !== null) {
      this.pausedTotalMs = this.pausedMs()
      this.pausedSince = null
      if (notifyReader) {
        this.reader()?.resumeReading?.()
      }
    }
  }

  private shedUntil(target: number): void {
    this.shedding = true
    try {
      while (this.total > target) {
        let largest: BacklogLease | undefined
        let largestBytes = 0
        for (const [lease, held] of this.bytes) {
          if (held > largestBytes) {
            largest = lease
            largestBytes = held
          }
        }
        if (!largest) {
          return
        }
        // shed() reports its dropped bytes through change(); one that reports nothing is dropped here.
        largest.shed()
        if (this.bytes.get(largest) === largestBytes) {
          this.bytes.delete(largest)
          this.total -= largestBytes
        }
      }
    } finally {
      this.shedding = false
    }
  }
}
