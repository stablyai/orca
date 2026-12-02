import { mergeDeferredReservedTypes } from './mailbox-pointer-state'

const STOP_DEADLINE_MS = 10_000
const MAX_ACTIVE_STOPS = 16

export type PointerInterruptObservation =
  | { kind: 'working' | 'ready' | 'stale' }
  | { kind: 'pending'; recheckAt?: number }

export type PointerInterrupt = {
  ptyId: string
  leafId: string
  mailbox: string
  turn: string
  observe: () => PointerInterruptObservation
  stop: (deadline: number, signal: AbortSignal) => boolean | Promise<boolean>
}

type Attempt = PointerInterrupt & {
  deadline: number
  parked: Map<string, ReadonlySet<string> | undefined>
  timer: ReturnType<typeof setTimeout> | undefined
  cancellation: AbortController
  recheckAt: number
}

/** Parks automatic PTY input. The ordinary mailbox rows and their consumers stay live. */
export class MailboxPointerInterrupts {
  private readonly active = new Map<string, Attempt>()
  private readonly byLeaf = new Map<string, Attempt>()
  private readonly attempted = new Map<string, string>()

  constructor(private readonly redrive: (mailbox: string, types?: ReadonlySet<string>) => void) {}

  arm(input: PointerInterrupt): void {
    const { ptyId, turn, leafId } = input
    if (
      this.active.size >= MAX_ACTIVE_STOPS ||
      this.active.has(ptyId) ||
      this.attempted.get(ptyId) === turn
    ) {
      return
    }
    this.attempted.delete(ptyId)
    const attempt: Attempt = {
      ...input,
      deadline: Date.now() + STOP_DEADLINE_MS,
      parked: new Map(),
      timer: undefined,
      cancellation: new AbortController(),
      recheckAt: 0
    }
    this.active.set(ptyId, attempt)
    this.byLeaf.set(leafId, attempt)
    this.schedule(attempt, attempt.deadline)
    setImmediate(() => void this.stop(attempt))
  }

  observeLeaf(leafId: string): void {
    const attempt = this.byLeaf.get(leafId)
    if (attempt) {
      this.observe(attempt.ptyId)
    }
  }

  holding(ptyId: string): boolean {
    return this.active.has(ptyId)
  }

  cancel(ptyId: string): void {
    const attempt = this.active.get(ptyId)
    if (attempt) {
      this.release(attempt)
    }
  }

  park(ptyId: string, mailbox: string, types?: ReadonlySet<string>): boolean {
    const attempt = this.active.get(ptyId)
    if (!attempt) {
      return false
    }
    const { parked } = attempt
    parked.set(mailbox, mergeDeferredReservedTypes(parked.has(mailbox), parked.get(mailbox), types))
    return true
  }

  observe(ptyId: string): void {
    const attempt = this.active.get(ptyId)
    if (!attempt) {
      return
    }
    try {
      if (Date.now() < attempt.deadline) {
        const evidence = attempt.observe()
        if (evidence.kind === 'working' || evidence.kind === 'pending') {
          const recheckAt = evidence.kind === 'pending' ? evidence.recheckAt : undefined
          this.schedule(attempt, Math.min(attempt.deadline, recheckAt ?? attempt.deadline))
          return
        }
      }
    } catch {
      // A retiring runtime can close its DB before the last hook edge.
    }
    this.release(attempt)
  }

  retire(ptyId: string): void {
    this.attempted.delete(ptyId)
    this.cancel(ptyId)
  }

  private async stop(attempt: Attempt): Promise<void> {
    const { ptyId, deadline, turn, cancellation } = attempt
    if (cancellation.signal.aborted) {
      return
    }
    try {
      if (Date.now() < deadline) {
        this.attempted.set(ptyId, turn)
        if (await attempt.stop(deadline, cancellation.signal)) {
          return
        }
      }
    } catch {
      // The ordinary receipt is already committed.
    }
    if (!cancellation.signal.aborted) {
      this.release(attempt)
    }
  }

  private schedule(attempt: Attempt, at: number): void {
    if (attempt.recheckAt === at && attempt.timer !== undefined) {
      return
    }
    clearTimeout(attempt.timer)
    attempt.recheckAt = at
    attempt.timer = setTimeout(
      () => {
        attempt.timer = undefined
        this.observe(attempt.ptyId)
      },
      Math.max(1, at - Date.now())
    )
    attempt.timer.unref?.()
  }

  private release(attempt: Attempt): void {
    this.active.delete(attempt.ptyId)
    if (this.byLeaf.get(attempt.leafId) === attempt) {
      this.byLeaf.delete(attempt.leafId)
    }
    clearTimeout(attempt.timer)
    attempt.cancellation.abort()
    if (!attempt.parked.has(attempt.mailbox)) {
      this.redrive(attempt.mailbox)
    }
    for (const [mailbox, types] of attempt.parked) {
      this.redrive(mailbox, types)
    }
  }
}
