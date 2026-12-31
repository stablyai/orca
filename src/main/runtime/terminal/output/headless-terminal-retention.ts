import type { RuntimeHeadlessTerminal } from '../records/runtime-terminal-state-records'

/** Quiet daemon-backed Main mirrors are evicted so idle shells do not duplicate @xterm/headless in Main. */
const IDLE_DAEMON_EMULATOR_EVICT_MS = 15_000
const MIN_EVICT_RESCHEDULE_MS = 1_000

type IdleDaemonEvictionCallbacks = {
  providerPreferred: Set<string>
  isProtectedForAgent: (ptyId: string) => boolean
  onDisposed?: (ptyId: string) => void
  markExitedWhilePending?: (ptyId: string) => boolean
}

/** Frees each PTY's headless model, but keeps it readable past the exit while a stream still holds it. */
export class HeadlessTerminalRetention {
  private readonly exitHolds = new Map<
    string,
    { count: number; exited: RuntimeHeadlessTerminal | null }
  >()
  private evictTimer: ReturnType<typeof setTimeout> | null = null

  constructor(
    private readonly live: Map<string, RuntimeHeadlessTerminal>,
    private readonly hydration: Map<string, 'pending' | 'done'>,
    private readonly isConnected: (ptyId: string) => boolean,
    private readonly eviction?: IdleDaemonEvictionCallbacks
  ) {}

  // An exited PTY's held model answers only while no live PTY has taken its id.
  readable(ptyId: string): RuntimeHeadlessTerminal | undefined {
    return (
      this.live.get(ptyId) ??
      (this.isConnected(ptyId) ? undefined : (this.exitHolds.get(ptyId)?.exited ?? undefined))
    )
  }

  /** Arms a single-shot idle eviction check for redundant daemon-backed Main mirrors. */
  noteDaemonEmulatorActivity(): void {
    if (!this.eviction || this.evictTimer !== null) {
      return
    }
    this.scheduleEviction(IDLE_DAEMON_EMULATOR_EVICT_MS)
  }

  /** Keeps the PTY's model readable through its exit until released, so a stream mid-publication can still serialize it. */
  holdThroughExit(ptyId: string): () => void {
    const hold = this.exitHolds.get(ptyId) ?? { count: 0, exited: null }
    this.exitHolds.set(ptyId, hold)
    hold.count += 1
    let released = false
    return () => {
      if (released) {
        return
      }
      released = true
      hold.count -= 1
      if (hold.count > 0) {
        return
      }
      this.exitHolds.delete(ptyId)
      if (hold.exited) {
        disposeHeadlessEmulator(hold.exited)
      }
    }
  }

  disposeOnExit(ptyId: string): void {
    const hold = this.exitHolds.get(ptyId)
    const state = this.live.get(ptyId)
    if (!state) {
      if (hold && this.eviction?.markExitedWhilePending?.(ptyId)) {
        this.hydration.delete(ptyId)
        return
      }
      this.dispose(ptyId)
      return
    }
    if (!hold) {
      this.dispose(ptyId)
      return
    }
    this.hydration.delete(ptyId)
    this.eviction?.onDisposed?.(ptyId)
    // Out of the live map, so a same-id PTY starts fresh; the last hold's release disposes the emulator.
    this.detach(ptyId, state)
    if (hold.exited) {
      disposeHeadlessEmulator(hold.exited)
    }
    hold.exited = state
  }

  dispose(ptyId: string): void {
    this.hydration.delete(ptyId)
    this.eviction?.onDisposed?.(ptyId)
    const state = this.live.get(ptyId)
    if (!state) {
      return
    }
    this.detach(ptyId, state)
    disposeHeadlessEmulator(state)
    if (this.live.size === 0 && this.evictTimer !== null) {
      clearTimeout(this.evictTimer)
      this.evictTimer = null
    }
  }

  private scheduleEviction(delayMs: number): void {
    this.evictTimer = setTimeout(() => {
      this.evictTimer = null
      this.evictIdleDaemonEmulators()
    }, delayMs)
    this.evictTimer.unref?.()
  }

  private evictIdleDaemonEmulators(): void {
    if (!this.eviction) {
      return
    }
    const now = Date.now()
    let nextDeadline = Number.POSITIVE_INFINITY
    const toEvict: string[] = []
    for (const [ptyId, state] of this.live) {
      if (
        !state.providerOwnsScrollback ||
        this.exitHolds.has(ptyId) ||
        this.hydration.get(ptyId) === 'pending' ||
        state.emulator.isSynchronizedOutput ||
        state.placeholderImages.hasRetainedImages ||
        state.emulator.colorState !== undefined ||
        this.eviction.isProtectedForAgent(ptyId)
      ) {
        continue
      }
      const lastAt = state.lastOutputAt ?? now
      if (now - lastAt < IDLE_DAEMON_EMULATOR_EVICT_MS) {
        nextDeadline = Math.min(nextDeadline, lastAt + IDLE_DAEMON_EMULATOR_EVICT_MS)
        continue
      }
      toEvict.push(ptyId)
    }
    for (const ptyId of toEvict) {
      this.eviction.providerPreferred.add(ptyId)
      this.dispose(ptyId)
    }
    if (Number.isFinite(nextDeadline)) {
      this.scheduleEviction(Math.max(MIN_EVICT_RESCHEDULE_MS, nextDeadline - Date.now()))
    }
  }

  private detach(ptyId: string, state: RuntimeHeadlessTerminal): void {
    this.live.delete(ptyId)
    // Sever reply forwarding before queued writes finish so reused PTY ids cannot receive stale replies.
    state.emulator.disableQueryReplyForwarding()
    state.ownership.dispose()
  }
}

function disposeHeadlessEmulator(state: RuntimeHeadlessTerminal): void {
  const dispose = (): void => {
    state.placeholderImages.dispose()
    state.emulator.dispose()
  }
  state.writeChain.finally(dispose).catch(dispose)
}
