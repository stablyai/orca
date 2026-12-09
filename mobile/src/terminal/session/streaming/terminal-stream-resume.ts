type TerminalResumePosition = { streamToken: string; units: number }

/**
 * Where each mounted xterm stopped on its last credited stream, and which terminals still wait for their catch-up.
 * A document that loses its buffer (reload, remount, iOS foreground repaint, cache clear) must be forgotten.
 */
export class TerminalResumeState {
  private readonly positions = new Map<string, TerminalResumePosition>()
  private readonly catchingUp = new Set<string>()
  // Live streams whose position would be kept if they stopped now.
  private readonly resumable = new Set<string>()
  private readonly listeners = new Set<() => void>()

  take(handle: string): TerminalResumePosition | null {
    const position = this.positions.get(handle) ?? null
    this.positions.delete(handle)
    return position
  }

  hasPosition(handle: string): boolean {
    return this.positions.has(handle)
  }

  save(handle: string, position: TerminalResumePosition): void {
    this.positions.set(handle, position)
  }

  /** The xterm lost what it showed (document reload, iOS foreground repaint, cache clear). */
  forget(handle?: string): void {
    if (handle === undefined) {
      this.positions.clear()
    } else {
      this.positions.delete(handle)
    }
  }

  holdsAny(): boolean {
    return this.positions.size > 0
  }

  /** Whether a live stream on `handle` would resume after a cancel, so cancelling it costs no snapshot. */
  canResume(handle: string): boolean {
    return this.resumable.has(handle)
  }

  setResumable(handle: string, resumable: boolean): void {
    if (resumable) {
      this.resumable.add(handle)
    } else {
      this.resumable.delete(handle)
    }
  }

  isCatchingUp(handle: string): boolean {
    return this.catchingUp.has(handle)
  }

  setCatchingUp(handle: string, active: boolean): void {
    if (active === this.catchingUp.has(handle)) {
      return
    }
    if (active) {
      this.catchingUp.add(handle)
    } else {
      this.catchingUp.delete(handle)
    }
    this.notify()
  }

  // For useSyncExternalStore, so only the header re-renders when a catch-up starts or ends.
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  anyCatchingUp = (): boolean => this.catchingUp.size > 0

  private notify(): void {
    for (const listener of this.listeners) {
      listener()
    }
  }
}

/**
 * One subscription's resume cursor: Output units (UTF-16, as received) the xterm committed on the stream its
 * `subscribed` reply named, counted after that stream's generation-committed snapshot or `replayEnd` barrier.
 */
export function createTerminalStreamResumeCursor(
  state: TerminalResumeState,
  handle: string,
  // Only a credited stream into a rendered xterm resumes: the host records positions only for those.
  canResume: boolean
) {
  const resume = canResume ? state.take(handle) : null
  let streamToken: string | null = null
  let pendingToken: string | null = null
  let streamId: unknown
  let stagedSnapshotStreamId: unknown
  let stagedSnapshotGeneration: number | undefined
  let applying = false
  let committed = false
  let awaitingReplayEnd = false
  let invalidated = false
  let units = 0

  const setToken = (token: string | null) => {
    streamToken = token
    state.setResumable(handle, token !== null)
  }

  const promotePendingToken = () => {
    if (!invalidated && pendingToken !== null) {
      setToken(pendingToken)
    }
  }

  const invalidateAllTokens = () => {
    invalidated = true
    pendingToken = null
    setToken(null)
  }

  state.setCatchingUp(handle, resume !== null)
  return {
    params: resume ? { resume } : {},
    isAwaitingReplayEnd: () => awaitingReplayEnd,
    /**
     * True when the host resumed. Never clears `catchingUp` or promotes resumability inside `subscribed`;
     * completion waits for `{ type: 'metadata', replayEnd: true }` + document parse commit (or write fence on legacy hosts).
     */
    subscribed(reply: Record<string, unknown>): boolean {
      pendingToken =
        reply.outputAck === true && typeof reply.streamToken === 'string' ? reply.streamToken : null
      setToken(null)
      streamId = reply.streamId
      stagedSnapshotStreamId = undefined
      stagedSnapshotGeneration = undefined
      units = 0
      committed = false
      invalidated = false
      applying = resume !== null && reply.resumed === true
      awaitingReplayEnd = applying && reply.replayEnd === true
      if (applying) {
        state.setCatchingUp(handle, true)
      }
      return applying
    },
    /** Stages an `init` generation so live output arriving while xterm drains the snapshot is counted, without claiming commit yet. */
    snapshotStaged(snapshotStreamId: unknown, generation?: number): void {
      if (snapshotStreamId !== streamId) {
        return
      }
      stagedSnapshotStreamId = snapshotStreamId
      stagedSnapshotGeneration = generation
      applying = true
      committed = false
      awaitingReplayEnd = false
      invalidated = false
      units = 0
      setToken(null)
    },
    /** Clears an aborted `init` generation before commit without burning `pendingToken` if a replacement snapshot commits on this stream. */
    abortStagedSnapshot(snapshotStreamId: unknown, generation?: number): void {
      if (
        stagedSnapshotStreamId === snapshotStreamId &&
        (generation === undefined || stagedSnapshotGeneration === generation)
      ) {
        stagedSnapshotStreamId = undefined
        stagedSnapshotGeneration = undefined
        applying = false
        committed = false
        units = 0
        setToken(null)
      }
    },
    /** Marks the snapshot committed ONLY once `{ type: 'ready', generation }` confirms that exact `init` generation. */
    snapshotApplied(snapshotStreamId: unknown, generation?: number): boolean {
      if (snapshotStreamId !== streamId) {
        return false
      }
      if (
        stagedSnapshotStreamId !== undefined &&
        (stagedSnapshotStreamId !== snapshotStreamId || stagedSnapshotGeneration !== generation)
      ) {
        return false
      }
      if (stagedSnapshotStreamId === undefined) {
        applying = true
        units = 0
      }
      awaitingReplayEnd = false
      committed = !invalidated
      promotePendingToken()
      state.setCatchingUp(handle, false)
      return true
    },
    /** Completes a `replayEnd` resume barrier once all prior replayed writes on `streamId` have committed. */
    replayCompleted(replayStreamId: unknown): boolean {
      if (replayStreamId !== streamId || !applying || !awaitingReplayEnd) {
        return false
      }
      awaitingReplayEnd = false
      committed = !invalidated
      promotePendingToken()
      state.setCatchingUp(handle, false)
      return true
    },
    /** Settles a non-foreground legacy resume (host without `replayEnd`) after the document write fence drains. */
    legacyResumeSettled(settledStreamId: unknown): boolean {
      if (settledStreamId !== streamId || !applying || awaitingReplayEnd) {
        return false
      }
      committed = !invalidated
      promotePendingToken()
      state.setCatchingUp(handle, false)
      return true
    },
    output(event: Record<string, unknown>, written: boolean): void {
      // Output before this stream's snapshot is replaced by it.
      if (!applying) {
        return
      }
      // A hole or a foreign stream's output means the xterm no longer matches any count the host recorded.
      if (!written || event.streamId !== streamId || typeof event.chunk !== 'string') {
        invalidateAllTokens()
        return
      }
      units += event.chunk.length
    },
    /** A mid-stream snapshot or aborted write queue invalidates the host resume cursor for this stream. */
    invalidate(): void {
      invalidateAllTokens()
    },
    ended(type: 'end' | 'error'): void {
      // An error or a drop before replayEnd/snapshot commit means the xterm cannot trust the partial count.
      if (type === 'error' || !committed || awaitingReplayEnd) {
        invalidateAllTokens()
      }
    },
    /** Keeps the position for the next subscribe ONLY when the snapshot/replay barrier committed and xterm still shows it. */
    stop(stillShown: boolean): void {
      state.setCatchingUp(handle, false)
      if (committed && !awaitingReplayEnd && applying && streamToken !== null && stillShown) {
        state.save(handle, { streamToken, units })
      }
      pendingToken = null
      setToken(null)
    }
  }
}
