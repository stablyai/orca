import type {
  RuntimePtyWorktreeRecord,
  RuntimeHeadlessTerminal
} from '../records/runtime-terminal-state-records'
import { KittyPlaceholderImages } from './kitty-placeholder-images'
import { getLoadedHeadlessEmulator } from '../../../daemon/emulation/headless-emulator-loader'
import { isNativeWindowsConptyPty } from './terminal-model-query-authority'
import { getTerminalViewAttributes } from '../view/terminal-view-attribute-store'
import { PtyShellOwnershipMirror } from '../query/pty-shell-ownership-mirror'
import { PROCESS_BOUNDARY_GROUND } from '#shared/terminal/protocol/input-modes/terminal-mode-reset-profiles'
import { ptyPathFlavor } from './terminal-cwd-tracker'
import { release } from 'node:os'
import { isRemoteRuntimePtyId } from '#shared/remote-runtime/remote-runtime-pty-id'
import { parseAppSshPtyId } from '#shared/remote-runtime/ssh/ssh-pty-id'
import { windowsPtyForOwnerMachine } from '#shared/terminal/pty/native-process/xterm-conpty-options'
import type { XtermConptyOptions } from '#shared/terminal/pty/native-process/xterm-conpty-options'
import { getRegisteredSshState } from '../../../ssh/targets/ssh-target-registry'
import type { RuntimePtyController } from '../lifecycle/runtime-pty-controller-contract'

export type HeadlessTerminalModelsHost = {
  getPty(ptyId: string): RuntimePtyWorktreeRecord | undefined
  getWslDistro(ptyId: string): string | undefined
  getController(): RuntimePtyController | null
  getScrollbackRows(): number
  getSize(ptyId: string): { cols: number; rows: number } | null
  getLifecycleGeneration(ptyId: string): number
  isCurrentGeneration(ptyId: string, generation: number): boolean
  forwardsQueryReply(ptyId: string, reply: string): boolean
  scanProviderModes(ptyId: string, data: string): void
}

/** Creates, sizes and clears the headless model main keeps of each terminal. */
export class HeadlessTerminalModels {
  constructor(
    private readonly host: HeadlessTerminalModelsHost,
    readonly live: Map<string, RuntimeHeadlessTerminal>
  ) {}

  /** SSH and paired-runtime panes run on their host's PTY, so the ConPTY model follows that machine. */
  private windowsPtyFor(ptyId: string): XtermConptyOptions | undefined {
    // Why the id too: main's copy starts on the first byte, before a restored relay PTY has a record.
    const sshConnectionId =
      this.host.getPty(ptyId)?.connectionId || parseAppSshPtyId(ptyId)?.connectionId
    if (sshConnectionId) {
      return windowsPtyForOwnerMachine(getRegisteredSshState(sshConnectionId)?.remotePlatform)
    }
    // Paired-server panes never stream into this process's runtime.
    if (isRemoteRuntimePtyId(ptyId)) {
      return undefined
    }
    return windowsPtyForOwnerMachine(process.platform, release())
  }

  /** Create runtime emulators with query forwarding and ConPTY DA1 override for seed, hydration and live bytes; daemon emulators use another factory. */
  create(ptyId: string, dims: { cols: number; rows: number }): RuntimeHeadlessTerminal {
    let state: RuntimeHeadlessTerminal | null = null
    const pathFlavor = ptyPathFlavor(this.host.getPty(ptyId))
    // When the owning daemon holds authoritative scrollback, avoid duplicating 5,000 rows (~5.7 MiB/terminal) in main.
    const providerOwnsScrollback =
      this.host.getController()?.canProvideAuthoritativeBufferSnapshot?.(ptyId) === true
    const HeadlessEmulator = getLoadedHeadlessEmulator()
    const emulator = new HeadlessEmulator({
      cols: dims.cols,
      rows: dims.rows,
      scrollback: providerOwnsScrollback ? 0 : this.scrollbackRows,
      pathFlavor,
      remotePosixFileUriAuthority:
        !!this.host.getPty(ptyId)?.connectionId && pathFlavor !== 'win32',
      wslDistro: this.host.getPty(ptyId)?.connectionId
        ? undefined
        : (this.host.getWslDistro(ptyId) ?? this.host.getPty(ptyId)?.wslDistro ?? undefined),
      windowsPty: this.windowsPtyFor(ptyId),
      // Use provider input for query replies to retain shell-ready/SSH routing without interactive echo metering.
      onQueryReply: (reply) => {
        // Queued links can outlive disposal; only the current state may reply to a reused PTY id.
        if (state !== null && this.live.get(ptyId) === state) {
          if (!this.host.forwardsQueryReply(ptyId, reply)) {
            return
          }
          // Query replies reach the current PTY reader while automatic startup commands wait for readiness.
          this.host.getController()?.write(ptyId, reply, 'query-reply')
        }
      }
    })
    if (isNativeWindowsConptyPty(ptyId)) {
      emulator.installConptyPrimaryDeviceAttributesOverride()
    }
    // Read latest viewer attributes at parse time; remain silent before the first push.
    emulator.installViewAttributeResponder(() => getTerminalViewAttributes())
    const viewAttributes = getTerminalViewAttributes()
    if (viewAttributes) {
      emulator.applyPushedViewAttributes(viewAttributes)
    }
    const constructed: RuntimeHeadlessTerminal = {
      emulator,
      placeholderImages: new KittyPlaceholderImages(emulator.responderParser),
      outputSequence: 0,
      writeChain: Promise.resolve(),
      providerOwnsScrollback,
      ownership: new PtyShellOwnershipMirror(async () => {
        const controller = this.host.getController()
        // Queued shell markers can outlive the SSH record even when we keep its screen.
        if (
          !controller?.confirmShellForeground ||
          this.live.get(ptyId) !== constructed ||
          constructed.prunedRemote
        ) {
          return false
        }
        const lifecycleGeneration = this.host.getLifecycleGeneration(ptyId)
        const confirmed = await controller.confirmShellForeground(ptyId)
        return (
          confirmed &&
          this.live.get(ptyId) === constructed &&
          this.host.isCurrentGeneration(ptyId, lifecycleGeneration)
        )
      })
    }
    state = constructed
    return state
  }

  /** Idempotently retrofit ConPTY DA1 when spawn metadata arrives after live bytes created the emulator. */
  ensureNativeWindowsConptyDa1Override(ptyId: string): void {
    if (isNativeWindowsConptyPty(ptyId)) {
      this.live.get(ptyId)?.emulator.installConptyPrimaryDeviceAttributesOverride()
    }
  }

  get scrollbackRows(): number {
    return this.host.getScrollbackRows()
  }

  reportedSize(ptyId: string): { cols: number; rows: number } | null {
    return this.host.getSize(ptyId)
  }

  sizeOf(ptyId: string): { cols: number; rows: number } {
    return this.host.getSize(ptyId) ?? { cols: 80, rows: 24 }
  }

  getOrCreate(ptyId: string): RuntimeHeadlessTerminal {
    const existing = this.live.get(ptyId)
    if (existing) {
      return existing
    }
    const state = this.create(ptyId, this.sizeOf(ptyId))
    this.live.set(ptyId, state)
    return state
  }

  resize(ptyId: string, cols: number, rows: number): void {
    const state = this.live.get(ptyId)
    if (!state) {
      return
    }
    const unpainted = state.unrepaintedReflowGrid
    // Why: a PTY resize off the reflowed grid makes the TUI repaint; an echo of it does not.
    if (unpainted && (unpainted.cols !== cols || unpainted.rows !== rows)) {
      state.unrepaintedReflowGrid = undefined
    }
    // Reflow joins the byte stream so snapshots cannot capture wraps from an out-of-order width change.
    state.writeChain = state.writeChain
      .then(() => {
        state.emulator.resize(cols, rows)
      })
      .catch(() => {
        // Best-effort mirror tracking; live PTY streaming must continue even
        // if xterm rejects a raced resize during teardown.
      })
  }

  /** A resize the PTY took before this mirror existed: the TUI repaints for it, so unlike a reflow it leaves the grid readable. */
  resizeToPtyGrid(ptyId: string, cols: number, rows: number): void {
    if (cols > 0 && rows > 0) {
      this.resize(ptyId, cols, rows)
    }
  }

  /** Reflow to provider-proven size after early live bytes used default geometry; preserve renderer restore baselines because no pane was measured. */
  reflowToPtyGrid(ptyId: string, cols: number, rows: number): void {
    if (cols <= 0 || rows <= 0) {
      return
    }
    const state = this.live.get(ptyId)
    if (!state) {
      return
    }
    const applied = state.emulator.getAppliedSize()
    this.resize(ptyId, cols, rows)
    // Why: nothing resized the PTY, so the TUI does not repaint and its cells keep the old grid.
    if (applied.cols !== cols || applied.rows !== rows) {
      state.unrepaintedReflowGrid = { cols, rows }
    }
  }

  // Public: desktop-initiated clears (ipc/pty.ts) must also drop this mobile
  // mirror or a resubscribing mobile client resurrects the cleared scrollback.
  async clear(ptyId: string): Promise<void> {
    const state = this.live.get(ptyId)
    if (!state) {
      return
    }
    // Queue clears after earlier output so it cannot repopulate cleared mobile scrollback.
    state.writeChain = state.writeChain.then(() => state.emulator.clearScrollback())
    await state.writeChain
  }

  // Public: Reset Terminal must ground this model too; park/reveal and mobile restore from it.
  async resetInputModes(ptyId: string): Promise<void> {
    // Why now, not on the chain: onPtyData scans live bytes into these on arrival.
    // Focus is outside their model, so the plain ground is exact.
    this.host.scanProviderModes(ptyId, PROCESS_BOUNDARY_GROUND)
    const state = this.live.get(ptyId)
    if (!state) {
      return
    }
    // Why on the chain: the ground must land after every PTY chunk already queued.
    const completion = state.writeChain.then(async () => {
      await state.emulator.write(state.ownership.groundInputModes())
      state.rendererSeedEscapeTail = undefined
    })
    state.writeChain = completion.catch(() => {})
    await completion
  }
}
