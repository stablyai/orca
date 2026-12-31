import type { PtyAttachScreen } from '../../../providers/pty/events'
import type { RuntimeHeadlessTerminal } from '../records/runtime-terminal-state-records'

/** Frees each PTY's headless model, but keeps it readable past the exit while a stream still holds it. */
export class HeadlessTerminalRetention {
  readonly attachScreens = new Map<string, PtyAttachScreen>()
  private readonly exitHolds = new Map<
    string,
    { count: number; exited: RuntimeHeadlessTerminal | null }
  >()

  constructor(
    private readonly live: Map<string, RuntimeHeadlessTerminal>,
    private readonly hydration: Map<string, 'pending' | 'done'>,
    private readonly isConnected: (ptyId: string) => boolean
  ) {}

  // An exited PTY's held model answers only while no live PTY has taken its id.
  readable(ptyId: string): RuntimeHeadlessTerminal | undefined {
    return (
      this.live.get(ptyId) ??
      (this.isConnected(ptyId) ? undefined : (this.exitHolds.get(ptyId)?.exited ?? undefined))
    )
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
    if (!hold || !state) {
      this.dispose(ptyId)
      return
    }
    this.hydration.delete(ptyId)
    // Out of the live map, so a same-id PTY starts fresh; the last hold's release disposes the emulator.
    this.detach(ptyId, state)
    if (hold.exited) {
      disposeHeadlessEmulator(hold.exited)
    }
    hold.exited = state
  }

  dispose(ptyId: string): void {
    this.attachScreens.delete(ptyId)
    this.hydration.delete(ptyId)
    const state = this.live.get(ptyId)
    if (!state) {
      return
    }
    this.detach(ptyId, state)
    disposeHeadlessEmulator(state)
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
