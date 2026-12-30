import type { TerminalExitCause } from '#shared/terminal/pty/lifecycle/terminal-exit-cause'

export const SYNTHETIC_KILL_EXIT_DUPLICATE_WINDOW_MS = 30_000

/** Preserve pane bindings across intentional exits: reversible keeps a wake hint; replaced awaits immediate or reconnect-time replacement; replaced-resume also holds an active worker Dispatch for its resumed agent. */
export type TerminalIntentionalStopKind = 'reversible' | 'replaced' | 'replaced-resume'

export function isReplacedIntentionalStop(stops: readonly TerminalIntentionalStopKind[]): boolean {
  return stops.includes('replaced') || stops.includes('replaced-resume')
}

// Missing worktrees share delayed-exit tracking but their panes must still be retired.
type TrackedStopKind = TerminalIntentionalStopKind | 'missing-worktree'
type IntentionalStopOwners = {
  inFlight: number
  stopped: boolean
  explicitClose?: true
  /** The wait for a sleep ended first; its host may still end the process. */
  givenUp?: { at: number; onLateExit?: () => void }
  endedLate?: true
}

type IntentionalStop = {
  /** Null until known; the first exit that claims the stop pins it to that process. */
  incarnationId: string | null
  /** Why per kind: overlapping stops of different kinds each hold their own label on the exit. */
  ownersByKind: Map<TrackedStopKind, IntentionalStopOwners>
  expiryTimer?: ReturnType<typeof setTimeout>
}

const NO_INTENTIONAL_STOP: readonly TerminalIntentionalStopKind[] = []

function hasInFlightOwners(stop: IntentionalStop): boolean {
  return [...stop.ownersByKind.values()].some((owners) => owners.inFlight > 0)
}

/** The one register of PTY stops main made on purpose, read by every exit path. */
export class TerminalIntentionalStops {
  private readonly stopsByPtyId = new Map<string, IntentionalStop>()

  constructor(private readonly onSettled?: (ptyId: string, stopped: boolean) => void) {}

  /** Registers one owner's stop; call the result once with whether the stop landed. */
  mark(
    ptyId: string,
    kind: TrackedStopKind,
    incarnationId: string | null,
    /** Runs if this sleep ends the process only after its caller was told it had not. */
    onLateExit?: () => void
  ): (stopped: boolean) => void {
    let stop = this.stopsByPtyId.get(ptyId)
    if (stop && this.joins(stop, incarnationId)) {
      clearTimeout(stop.expiryTimer)
      stop.expiryTimer = undefined
      stop.incarnationId ??= incarnationId
    } else {
      clearTimeout(stop?.expiryTimer)
      stop = { incarnationId, ownersByKind: new Map() }
      this.stopsByPtyId.set(ptyId, stop)
    }
    // A newer stop says what happens to the pane.
    this.dropGivenUpSleep(stop)
    const owners = stop.ownersByKind.get(kind) ?? { inFlight: 0, stopped: false }
    owners.inFlight += 1
    stop.ownersByKind.set(kind, owners)
    const owned = stop
    let settled = false
    return (stopped) => {
      if (settled || this.stopsByPtyId.get(ptyId) !== owned) {
        return
      }
      settled = true
      owners.stopped ||= stopped
      owners.inFlight -= 1
      // A lost cleanup reply can still be followed by the daemon or relay's exit.
      if (owners.inFlight === 0 && !owners.stopped && kind !== 'missing-worktree') {
        if (kind === 'reversible') {
          owners.givenUp = { at: Date.now(), onLateExit }
        } else {
          owned.ownersByKind.delete(kind)
        }
      }
      this.settleIfIdle(ptyId, owned)
      if (kind !== 'missing-worktree') {
        this.onSettled?.(ptyId, stopped)
      }
    }
  }

  /** A separate close can arrive before the cleanup reports whether it landed. */
  noteStopRequest(ptyId: string, source?: 'operator'): void {
    const stop = this.stopsByPtyId.get(ptyId)
    if (stop && this.dropGivenUpSleep(stop)) {
      this.settleIfIdle(ptyId, stop)
    }
    const cleanup = stop?.ownersByKind.get('missing-worktree')
    if (cleanup && (source === 'operator' || cleanup.inFlight === 0)) {
      cleanup.explicitClose = true
    }
  }

  /** Decides whether an exit is the late end of a sleep that was given up, or the shell's own. */
  noteExit(
    ptyId: string,
    exitIncarnationId: string | null | undefined,
    reportedCause: TerminalExitCause | undefined
  ): void {
    const stop = this.claim(ptyId, exitIncarnationId)
    const sleep = stop?.ownersByKind.get('reversible')
    if (!stop || !sleep?.givenUp) {
      return
    }
    const { at, onLateExit } = sleep.givenUp
    sleep.givenUp = undefined
    // Older hosts give no cause, so there only a prompt exit counts as the sleep's.
    const endedBySleep = reportedCause
      ? reportedCause.kind === 'operator_close'
      : Date.now() - at <= SYNTHETIC_KILL_EXIT_DUPLICATE_WINDOW_MS
    if (endedBySleep) {
      sleep.stopped = true
      sleep.endedLate = true
    } else {
      stop.ownersByKind.delete('reversible')
    }
    this.settleIfIdle(ptyId, stop)
    if (endedBySleep) {
      onLateExit?.()
    }
  }

  endedLateBySleep(ptyId: string, exitIncarnationId: string | null | undefined): boolean {
    return this.claim(ptyId, exitIncarnationId)?.ownersByKind.get('reversible')?.endedLate === true
  }

  /** Only stops that preserve the pane can change how its exit is handled. */
  claimExit(
    ptyId: string,
    exitIncarnationId: string | null | undefined
  ): readonly TerminalIntentionalStopKind[] {
    const stop = this.claim(ptyId, exitIncarnationId)
    if (!stop) {
      return NO_INTENTIONAL_STOP
    }
    const kinds: TerminalIntentionalStopKind[] = []
    for (const [kind, { givenUp }] of stop.ownersByKind) {
      if (kind !== 'missing-worktree' && !givenUp) {
        kinds.push(kind)
      }
    }
    return kinds
  }

  stoppedForMissingWorktree(ptyId: string, incarnationId: string | null): boolean {
    const cleanup = this.claim(ptyId, incarnationId)?.ownersByKind.get('missing-worktree')
    return !!cleanup && (cleanup.stopped || cleanup.inFlight > 0 || !cleanup.explicitClose)
  }

  private claim(
    ptyId: string,
    exitIncarnationId: string | null | undefined
  ): IntentionalStop | undefined {
    const stop = this.stopsByPtyId.get(ptyId)
    if (
      !stop ||
      (stop.incarnationId && exitIncarnationId && stop.incarnationId !== exitIncarnationId)
    ) {
      return undefined
    }
    stop.incarnationId ??= exitIncarnationId ?? null
    return stop
  }

  private dropGivenUpSleep({ ownersByKind }: IntentionalStop): boolean {
    return Boolean(ownersByKind.get('reversible')?.givenUp) && ownersByKind.delete('reversible')
  }

  /** Whether a stop of this PTY with the given kind is currently in flight. */
  isKindInFlight(ptyId: string, kind: TerminalIntentionalStopKind): boolean {
    return (this.stopsByPtyId.get(ptyId)?.ownersByKind.get(kind)?.inFlight ?? 0) > 0
  }

  /** Whether a stop of this PTY that may still be undone is in flight. */
  isReversibleStopInFlight(ptyId: string): boolean {
    return this.isKindInFlight(ptyId, 'reversible')
  }

  /** Clear an unpinned landed stop at spawn commit so a reused PTY id cannot claim the new process's exit. */
  noteSpawnCommit(ptyId: string): void {
    const stop = this.stopsByPtyId.get(ptyId)
    if (stop && stop.incarnationId === null && !hasInFlightOwners(stop)) {
      clearTimeout(stop.expiryTimer)
      this.stopsByPtyId.delete(ptyId)
    }
  }

  // Settled stops join only their known incarnation; reused ids with unknown identity must not inherit old stops.
  private joins(stop: IntentionalStop, incarnationId: string | null): boolean {
    if (stop.incarnationId !== null && stop.incarnationId === incarnationId) {
      return true
    }
    return hasInFlightOwners(stop) && (stop.incarnationId === null || incarnationId === null)
  }

  private settleIfIdle(ptyId: string, stop: IntentionalStop): void {
    if (hasInFlightOwners(stop)) {
      return
    }
    if (stop.ownersByKind.size === 0) {
      this.stopsByPtyId.delete(ptyId)
      return
    }
    clearTimeout(stop.expiryTimer)
    // Kept until that process ends, however late.
    if (stop.ownersByKind.get('reversible')?.givenUp) {
      return
    }
    // Keep a window for delayed SSH exits and duplicate synthetic/provider exits from the same process.
    stop.expiryTimer = setTimeout(() => {
      if (this.stopsByPtyId.get(ptyId) === stop) {
        this.stopsByPtyId.delete(ptyId)
      }
    }, SYNTHETIC_KILL_EXIT_DUPLICATE_WINDOW_MS)
    stop.expiryTimer.unref?.()
  }
}
