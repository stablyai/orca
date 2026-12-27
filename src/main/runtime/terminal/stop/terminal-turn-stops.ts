/** How long Orca holds its own typing behind a Stop it pressed before the mail goes out as ordinary mail. */
export const TERMINAL_TURN_STOP_HOLD_MS = 10_000
const TURN_STOP_TICK_MS = 500
const MAX_STOPPED_TURNS = 256

/** The agent turn a Stop is pressed in, and the mailbox whose mail waits for that turn to end. */
export type TerminalTurnStopTarget = {
  ptyId: string
  handle: string
  paneKey: string
  mailbox: string
  processIncarnation: string
  /** The main agent's turn start from its hook row when arming; null when no fresh row existed. */
  hookStartedAt: number | null
}

/** One armed hold; both calls act only while this exact hold is the PTY's current one. */
export type TerminalTurnStopLease = {
  /** The hold still stands: same turn, still working, before its deadline. */
  holds: () => boolean
  /** End the hold now and run ordinary delivery; `unspend` clears turn-spent state when no byte was written. */
  release: (unspend?: boolean) => void
}

type TurnStop = TerminalTurnStopTarget & {
  turn: string
  deadlineAt: number
  timer?: ReturnType<typeof setTimeout>
}

type TerminalTurnStopsDependencies = {
  /** The running turn's identity from keyed facts; null once the agent is not working in it. */
  observeTurn: (target: TerminalTurnStopTarget) => string | null
  /** Ordinary delivery once the hold ends; false when the PTY is disconnected and can take nothing. */
  redeliver: (target: TerminalTurnStopTarget) => boolean
  /** Ordinary retry of the mailbox, later, through whoever owns it then. */
  repoint: (mailbox: string) => void
  now?: () => number
}

/** The one register of Stops Orca pressed for interrupt mail: while one holds, Orca types nothing into
 *  that terminal. Every hold ends in ordinary delivery, at the turn's end or the deadline at the latest. */
export class TerminalTurnStops {
  private readonly stopsByPtyId = new Map<string, TurnStop>()
  /** Outlives the hold, so a turn is stopped at most once however many interrupts arrive. */
  private readonly stoppedTurnByPtyId = new Map<string, string>()
  /** A hold that ended while its PTY was disconnected: that PTY's retirement retries the mail. */
  private readonly owedMailboxByPtyId = new Map<string, string>()
  private readonly now: () => number

  constructor(private readonly deps: TerminalTurnStopsDependencies) {
    this.now = deps.now ?? (() => performance.now())
  }

  /** A hold already stands on this PTY, or this turn was stopped before: arming would do nothing. */
  isSpent(ptyId: string, turn: string): boolean {
    return this.stopsByPtyId.has(ptyId) || this.stoppedTurnByPtyId.get(ptyId) === turn
  }

  /** Hold this turn; null when the PTY's hold or this turn is already spent. */
  arm(target: TerminalTurnStopTarget, turn: string): TerminalTurnStopLease | null {
    if (this.isSpent(target.ptyId, turn)) {
      return null
    }
    this.owedMailboxByPtyId.delete(target.ptyId)
    this.stoppedTurnByPtyId.delete(target.ptyId)
    this.stoppedTurnByPtyId.set(target.ptyId, turn)
    const oldest = this.stoppedTurnByPtyId.keys().next().value
    if (this.stoppedTurnByPtyId.size > MAX_STOPPED_TURNS && oldest !== undefined) {
      this.stoppedTurnByPtyId.delete(oldest)
    }
    const stop: TurnStop = { ...target, turn, deadlineAt: this.now() + TERMINAL_TURN_STOP_HOLD_MS }
    this.stopsByPtyId.set(target.ptyId, stop)
    this.scheduleTick(stop)
    return {
      holds: () => this.stopsByPtyId.get(stop.ptyId) === stop && this.isHolding(stop),
      release: (unspend = false) => this.release(stop, unspend)
    }
  }

  /** Whether the delivery gate refuses this PTY: its Stop's turn still runs and the deadline has not passed. */
  holds(ptyId: string, deliveryTakesOver = false): boolean {
    const stop = this.stopsByPtyId.get(ptyId)
    if (!stop || this.isHolding(stop)) {
      return stop !== undefined
    }
    if (deliveryTakesOver) {
      // The ordinary delivery pass owns the wake now.
      this.forget(stop)
    }
    return false
  }

  /** The PTY exited or was pruned: drop its hold first, then retry its mail through the current owner. */
  retire(ptyId: string): void {
    const stop = this.stopsByPtyId.get(ptyId)
    const mailbox = stop?.mailbox ?? this.owedMailboxByPtyId.get(ptyId)
    this.owedMailboxByPtyId.delete(ptyId)
    if (stop) {
      this.forget(stop)
    }
    if (mailbox) {
      this.deps.repoint(mailbox)
    }
  }

  private isHolding(stop: TurnStop): boolean {
    if (this.now() >= stop.deadlineAt) {
      return false
    }
    try {
      return this.deps.observeTurn(stop) === stop.turn
    } catch {
      return false
    }
  }

  // Ticks need no edge: a turn end nobody reports still lapses by the deadline.
  private scheduleTick(stop: TurnStop): void {
    const delay = Math.max(0, Math.min(TURN_STOP_TICK_MS, stop.deadlineAt - this.now()))
    stop.timer = setTimeout(() => {
      if (this.stopsByPtyId.get(stop.ptyId) !== stop) {
        return
      }
      if (this.isHolding(stop)) {
        this.scheduleTick(stop)
      } else {
        this.release(stop)
      }
    }, delay)
    stop.timer.unref?.()
  }

  private release(stop: TurnStop, unspend = false): void {
    if (this.stopsByPtyId.get(stop.ptyId) !== stop) {
      return
    }
    if (unspend && this.stoppedTurnByPtyId.get(stop.ptyId) === stop.turn) {
      this.stoppedTurnByPtyId.delete(stop.ptyId)
    }
    this.forget(stop)
    try {
      if (!this.deps.redeliver(stop)) {
        this.owedMailboxByPtyId.set(stop.ptyId, stop.mailbox)
      }
    } catch {
      this.deps.repoint(stop.mailbox)
    }
  }

  private forget(stop: TurnStop): void {
    clearTimeout(stop.timer)
    this.stopsByPtyId.delete(stop.ptyId)
  }
}
