import { TERMINAL_INTERACTIVE_WAIT_PROBE_TIMEOUT_MS } from '../wait/terminal-interactive-probe-budget'
import { buildPreview } from './tail/terminal-tail-state'
import { MAX_PREVIEW_LINES } from './tail/terminal-tail-limits'
import type {
  RuntimeHeadlessTerminal,
  RuntimeVisibleTerminalState
} from '../records/runtime-terminal-state-records'
import {
  VISIBLE_TERMINAL_SNAPSHOT_RETRY_MS,
  VISIBLE_TERMINAL_SNAPSHOT_TIMEOUT_MS
} from './provider-snapshot-budget'
import {
  projectTerminalRows,
  projectTerminalTailLines,
  projectTerminalVisibleLines
} from '../../../daemon/emulation/terminal-screen-projection'
import { unwrapTerminalLines } from '../wait/claude-model-wait-screen'
import type { RuledScreen } from '../wait/screen-input-veto'
import { projectAnsiSnapshot } from './terminal-snapshot-projection'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import type { PtyProviderBufferSnapshot } from '../../../providers/pty/provider-contract'
import type { ProviderTerminalBuffers } from './provider-terminal-buffers'

export type TerminalScreensHost = {
  getModel(ptyId: string): RuntimeHeadlessTerminal | undefined
  /** Main's model holds only part of this terminal, so only the provider's frame counts. */
  prefersProvider(ptyId: string): boolean
  isHydrating(ptyId: string): boolean
  getTrackedMode(ptyId: string): { isAlternateScreen: boolean } | undefined
  getLifecycleGeneration(ptyId: string): number
  /** False too once the PTY's generation is forgotten. */
  isCurrentGeneration(ptyId: string, generation: number): boolean
  getOutputSequence(ptyId: string): number
  getSize(ptyId: string): { cols: number; rows: number } | null
}

/** What each terminal's screen shows now, from main's model or the provider's last frame. */
export class TerminalScreens {
  private readonly providerFrames = new Map<string, RuntimeVisibleTerminalState>()
  private readonly pendingReads = new Map<
    string,
    { generation: number; promise: Promise<RuntimeVisibleTerminalState | null> }
  >()
  private readonly providerRetryAt = new Map<string, number>()
  private readonly lateProviderFrames = new Map<
    string,
    Promise<RuntimeVisibleTerminalState | null>
  >()

  constructor(
    private readonly host: TerminalScreensHost,
    private readonly providerBuffers: ProviderTerminalBuffers
  ) {}

  // Normal-buffer resize replays scrollback; alt-screen TUIs repaint themselves. Restored partial models defer screen-mode authority to the provider.
  isAlternate(ptyId: string): boolean {
    if (this.host.prefersProvider(ptyId)) {
      return this.host.getTrackedMode(ptyId)?.isAlternateScreen ?? false
    }
    return (
      this.host.getModel(ptyId)?.emulator.isAlternateScreen ??
      this.host.getTrackedMode(ptyId)?.isAlternateScreen ??
      false
    )
  }

  /** The provider holds the screen and has not yet said which mode it is in. */
  isModeUnknown(ptyId: string): boolean {
    return this.host.prefersProvider(ptyId) && !this.host.getTrackedMode(ptyId)
  }

  /** The byte tail cannot follow an alternate-screen TUI's absolute cursor moves, so summarize its painted grid. */
  alternateScreenGridPreview(ptyId: string | null, preview: string): string {
    const emulator = this.wholeModel(ptyId)?.emulator
    // Why raw rows, not the read projection: it blanks a draft, so a typed prompt would read as empty.
    // The row cap bounds a near-empty screen painted with spaces, where each blank row is a full read.
    return emulator?.isAlternateScreen
      ? buildPreview(
          emulator.getBottomVisibleLines(MAX_PREVIEW_LINES, 4 * MAX_PREVIEW_LINES),
          ''
        ) || preview
      : preview
  }

  async readVisible(ptyId: string): Promise<RuntimeVisibleTerminalState | null> {
    const generation = this.host.getLifecycleGeneration(ptyId)
    const pending = this.pendingReads.get(ptyId)
    if (pending?.generation === generation) {
      return pending.promise
    }
    let entry: { generation: number; promise: Promise<RuntimeVisibleTerminalState | null> }
    const promise = this.loadVisible(ptyId).finally(() => {
      if (this.pendingReads.get(ptyId) === entry) {
        this.pendingReads.delete(ptyId)
      }
    })
    entry = { generation, promise }
    this.pendingReads.set(ptyId, entry)
    return promise
  }

  private async loadVisible(ptyId: string): Promise<RuntimeVisibleTerminalState | null> {
    const generation = this.host.getLifecycleGeneration(ptyId)
    const state = this.host.getModel(ptyId)
    const provider = this.host.prefersProvider(ptyId)
    if (provider) {
      const cached = this.currentProviderFrame(ptyId)
      if (cached) {
        return cached
      }
      const trackedMode = this.host.getTrackedMode(ptyId)
      if (!trackedMode || trackedMode.isAlternateScreen || state?.emulator.hasWriteGap) {
        return this.captureProviderFrame(ptyId)
      }
    }

    const outputSequence = this.host.getOutputSequence(ptyId)
    const headlessState = await this.readModelVisible(ptyId)
    if (
      this.host.getLifecycleGeneration(ptyId) !== generation ||
      this.host.getModel(ptyId) !== state
    ) {
      return null
    }
    // A queued write may have failed while the reader was waiting for it.
    if (state?.emulator.hasWriteGap) {
      return this.captureProviderFrame(ptyId)
    }
    if (!provider) {
      return headlessState
    }
    return headlessState
      ? { ...headlessState, isAlternateScreen: false }
      : { lines: [], isAlternateScreen: false, sequence: outputSequence, generation }
  }

  /** The provider's last frame while no later output or mode switch has outdated it. */
  currentProviderFrame(ptyId: string): RuntimeVisibleTerminalState | null {
    const cached = this.providerFrames.get(ptyId)
    const trackedMode = this.host.getTrackedMode(ptyId)
    return cached?.generation === this.host.getLifecycleGeneration(ptyId) &&
      this.host.getOutputSequence(ptyId) <= cached.sequence &&
      (!trackedMode || trackedMode.isAlternateScreen === cached.isAlternateScreen)
      ? cached
      : null
  }

  /** The frame of a capture that outlived its wait, once it lands in the cache; undefined when none is pending. */
  lateProviderFrame(ptyId: string): Promise<RuntimeVisibleTerminalState | null> | undefined {
    return this.lateProviderFrames.get(ptyId)
  }

  /** Asks the provider for its current frame and caches it; null while it cannot give one now. */
  async captureProviderFrame(ptyId: string): Promise<RuntimeVisibleTerminalState | null> {
    const generation = this.host.getLifecycleGeneration(ptyId)
    if ((this.providerRetryAt.get(ptyId) ?? 0) > Date.now()) {
      return null
    }

    const { snapshot, late } = await this.providerBuffers.await(
      ptyId,
      { scrollbackRows: 0, visibleProjection: true },
      { timeoutMs: VISIBLE_TERMINAL_SNAPSHOT_TIMEOUT_MS }
    )
    if (late && this.host.isCurrentGeneration(ptyId, generation)) {
      // Why: later reads must not re-await a slow capture; its frame lands in the cache instead.
      this.providerRetryAt.set(ptyId, Number.POSITIVE_INFINITY)
      const landing = late
        .then((landed) => this.adoptProviderFrame(ptyId, generation, landed))
        .catch(() => null)
      this.lateProviderFrames.set(ptyId, landing)
      // A replaced process's later capture owns the entry by then.
      void landing.finally(() => {
        if (this.lateProviderFrames.get(ptyId) === landing) {
          this.lateProviderFrames.delete(ptyId)
        }
      })
      return null
    }
    return this.adoptProviderFrame(ptyId, generation, snapshot)
  }

  private async adoptProviderFrame(
    ptyId: string,
    generation: number,
    snapshot: PtyProviderBufferSnapshot | null
  ): Promise<RuntimeVisibleTerminalState | null> {
    if (!this.host.isCurrentGeneration(ptyId, generation)) {
      return null
    }
    if (!snapshot) {
      this.providerRetryAt.set(ptyId, Date.now() + VISIBLE_TERMINAL_SNAPSHOT_RETRY_MS)
      return null
    }
    this.providerRetryAt.delete(ptyId)
    if (this.providerBuffers.sawLiveModeSwitch(snapshot)) {
      // Why: the provider frame can predate a mode switch observed while its
      // RPC was pending; the ordered live emulator owns the post-switch grid.
      const liveState = await this.readModelVisible(ptyId)
      if (liveState && liveState.isAlternateScreen === (snapshot.alternateScreen ?? false)) {
        return liveState
      }
    }
    const projection = snapshot.visibleProjection ?? (await projectAnsiSnapshot(snapshot))
    if (
      !projection ||
      !this.host.isCurrentGeneration(ptyId, generation) ||
      this.host.getOutputSequence(ptyId) > snapshot.seq
    ) {
      return null
    }
    const visibleState: RuntimeVisibleTerminalState = {
      ...projection,
      isAlternateScreen: snapshot.alternateScreen ?? false,
      sequence: snapshot.seq,
      generation
    }
    this.providerFrames.set(ptyId, visibleState)
    return visibleState
  }

  async readModelVisible(ptyId: string): Promise<RuntimeVisibleTerminalState | null> {
    const state = this.host.getModel(ptyId)
    if (!state || state.emulator.hasWriteGap) {
      return null
    }
    const generation = this.host.getLifecycleGeneration(ptyId)
    await state.writeChain
    if (
      state.emulator.hasWriteGap ||
      this.host.getModel(ptyId) !== state ||
      this.host.getLifecycleGeneration(ptyId) !== generation
    ) {
      return null
    }
    return {
      ...projectTerminalVisibleLines(state.emulator),
      isAlternateScreen: state.emulator.isAlternateScreen,
      sequence: state.outputSequence,
      generation
    }
  }

  /** The screen a wait judges; null when none is current, undefined once the process is replaced. */
  async readForWait(ptyId: string): Promise<RuntimeVisibleTerminalState | null | undefined> {
    const generation = this.host.getLifecycleGeneration(ptyId)
    const screen = await withTimeout(
      this.readVisible(ptyId),
      TERMINAL_INTERACTIVE_WAIT_PROBE_TIMEOUT_MS,
      null
    )
    if (generation !== this.host.getLifecycleGeneration(ptyId)) {
      return undefined
    }
    return screen &&
      screen.generation === generation &&
      screen.sequence >= this.host.getOutputSequence(ptyId)
      ? screen
      : null
  }

  /** Synchronous visible grid of the live emulator, for tui-idle body evidence; of a split screen, the
   *  pane that takes typed text. Null when the model is not the whole screen: a provider-restored
   *  partial suffix or a pending hydration. */
  readLines(ptyId: string | null | undefined): string[] | null {
    const state = this.wholeModel(ptyId)
    if (!state) {
      return null
    }
    const pane = state.emulator.isAlternateScreen ? state.emulator.getCursorLineContext() : null
    if (pane?.paneColumns && !pane.cursorHidden) {
      return [...pane.rows, ...pane.rowsBelow].filter((row) => row.trim())
    }
    // Why unawaited writeChain: callers are synchronous; a grid one chunk behind is re-read next poll.
    return projectTerminalVisibleLines(state.emulator).lines
  }

  /** Logical (soft-wraps joined) tail lines of the live emulator, for width-invariant screen checks. */
  readLogicalLines(ptyId: string | null | undefined): string[] | null {
    const state = this.wholeModel(ptyId)
    // Bounded tail keeps earlier reply rows visible when a narrow resize pushes them above the viewport.
    const proj = state ? projectTerminalTailLines(state.emulator, 200) : null
    return proj ? unwrapTerminalLines(proj.lines, proj.tailRows) : null
  }

  /** The ruled grid only once it has applied every PTY chunk and exited synchronized output. */
  readCaughtUpRuled(ptyId: string): RuledScreen | null {
    const state = this.host.getModel(ptyId)
    return state?.outputSequence === this.host.getOutputSequence(ptyId) &&
      !state.emulator.isSynchronizedOutput
      ? this.readRuled(ptyId)
      : null
  }

  /** The grid a screen-ruled agent's rule reads: as painted, and only on the PTY's own size. */
  readRuled(ptyId: string | null | undefined): RuledScreen | null {
    const state = this.wholeModel(ptyId)
    if (!ptyId || !state || state.unrepaintedReflowGrid !== undefined) {
      return null
    }
    // Why: a TUI painted for another grid garbles on this one, and a screen rule would refuse it.
    const ptySize = this.host.getSize(ptyId)
    const grid = state.emulator.getAppliedSize()
    if (!ptySize || ptySize.cols !== grid.cols || ptySize.rows !== grid.rows) {
      return null
    }
    // Why raw rows, not the read projection: it blanks a composer it takes for a draft, and Cline's
    // placeholder reads as one, so a typed draft and an empty composer would look the same.
    return {
      ...projectTerminalRows(state.emulator.getVisibleRows()),
      alternateScreen: state.emulator.isAlternateScreen
    }
  }

  wholeModel(ptyId: string | null | undefined): RuntimeHeadlessTerminal | null {
    if (!ptyId) {
      return null
    }
    const state = this.host.getModel(ptyId)
    if (!state || this.host.prefersProvider(ptyId) || this.host.isHydrating(ptyId)) {
      return null
    }
    return state
  }

  /** The whole model once every PTY chunk is applied and no repaint is under way; null otherwise. */
  caughtUpModel(ptyId: string): RuntimeHeadlessTerminal | null {
    const state = this.wholeModel(ptyId)
    return state &&
      state.unrepaintedReflowGrid === undefined &&
      state.outputSequence >= this.host.getOutputSequence(ptyId) &&
      !state.emulator.isSynchronizedOutput
      ? state
      : null
  }

  /** For a PTY whose screen restarts or ends. */
  forgetProviderFrame(ptyId: string): void {
    this.providerFrames.delete(ptyId)
    this.providerRetryAt.delete(ptyId)
    this.lateProviderFrames.delete(ptyId)
  }
}
