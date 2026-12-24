import { SYNTHETIC_KILL_EXIT_DUPLICATE_WINDOW_MS } from '../../../ipc/pty/delivery/visibility-state'

/** Preserve pane bindings across intentional exits: reversible keeps a wake hint; replaced awaits immediate or reconnect-time replacement; replaced-resume also holds an active worker Dispatch for its resumed agent. */
export type TerminalIntentionalStopKind = 'reversible' | 'replaced' | 'replaced-resume'

export function isReplacedIntentionalStop(stops: readonly TerminalIntentionalStopKind[]): boolean {
  return stops.includes('replaced') || stops.includes('replaced-resume')
}

// Missing worktrees share delayed-exit tracking but their panes must still be retired.
type TrackedStopKind = TerminalIntentionalStopKind | 'missing-worktree'
type IntentionalStopOwners = { inFlight: number; stopped: boolean; explicitClose?: true }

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
    incarnationId: string | null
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
        owned.ownersByKind.delete(kind)
      }
      this.settleIfIdle(ptyId, owned)
      if (kind !== 'missing-worktree') {
        this.onSettled?.(ptyId, stopped)
      }
    }
  }

  /** A separate close can arrive before the cleanup reports whether it landed. */
  noteStopRequest(ptyId: string, source?: 'operator'): void {
    const cleanup = this.stopsByPtyId.get(ptyId)?.ownersByKind.get('missing-worktree')
    if (cleanup && (source === 'operator' || cleanup.inFlight === 0)) {
      cleanup.explicitClose = true
    }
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
    for (const kind of stop.ownersByKind.keys()) {
      if (kind !== 'missing-worktree') {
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
    // Keep a window for delayed SSH exits and duplicate synthetic/provider exits from the same process.
    stop.expiryTimer = setTimeout(() => {
      if (this.stopsByPtyId.get(ptyId) === stop) {
        this.stopsByPtyId.delete(ptyId)
      }
    }, SYNTHETIC_KILL_EXIT_DUPLICATE_WINDOW_MS)
    stop.expiryTimer.unref?.()
  }
}
