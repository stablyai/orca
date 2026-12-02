import { OrcaRuntimeWithCaptureProviderTerminalBuffer } from './provider-buffer-capture'
import { TERMINAL_INTERACTIVE_WAIT_PROBE_TIMEOUT_MS } from '../wait/terminal-interactive-probe-budget'
import type { RuntimeTerminalProjection } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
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
  projectTerminalTailLines,
  projectTerminalVisibleLines
} from '../../../daemon/emulation/terminal-screen-projection'
import { unwrapTerminalLines } from '../wait/claude-model-wait-screen'
import { visibleNonBlankTerminalLines } from './tail/terminal-tail-read'
import type { RuledScreen } from '../wait/screen-input-veto'
import { readScreenClearingBlockedTail } from '../wait/blocked-tail-screen-clear'
import { TUI_IDLE_QUIESCENCE_MS } from '../wait/terminal-idle-policy'
import { HeadlessEmulator } from '../../../daemon/emulation/headless-emulator'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import type { PtyProviderBufferSnapshot } from '../../../providers/pty/provider-contract'

export abstract class OrcaRuntimeWithVisibleSnapshotPreview extends OrcaRuntimeWithCaptureProviderTerminalBuffer {
  protected async visibleSnapshotPreview(ptyId: string, preview: string): Promise<string> {
    const knownAlternateScreen = this.isTerminalAlternateScreen(ptyId)
    const providerModeUnknown =
      this.providerSnapshotPreferredPtys.has(ptyId) && !this.providerModeTrackersByPtyId.has(ptyId)
    if (!providerModeUnknown && !knownAlternateScreen && !this.headlessTerminals.has(ptyId)) {
      return preview
    }
    const visibleState = await this.readVisibleTerminalState(ptyId)
    if (!knownAlternateScreen && !visibleState?.isAlternateScreen) {
      return preview
    }
    let projection: RuntimeTerminalProjection = visibleState ?? { lines: [] }
    if (projection.lines.length === 0) {
      projection = await this.readRendererVisibleSnapshotLines(ptyId)
    }
    return projection.lines.length > 0 ? buildPreview(projection.lines, '') : preview
  }

  /** The byte tail cannot follow an alternate-screen TUI's absolute cursor moves, so summarize its painted grid. */
  protected alternateScreenGridPreview(ptyId: string | null, preview: string): string {
    const emulator = this.readWholeScreenModel(ptyId)?.emulator
    // Why raw rows, not the read projection: it blanks a draft, so a typed prompt would read as empty.
    // The row cap bounds a near-empty screen painted with spaces, where each blank row is a full read.
    return emulator?.isAlternateScreen
      ? buildPreview(
          emulator.getBottomVisibleLines(MAX_PREVIEW_LINES, 4 * MAX_PREVIEW_LINES),
          ''
        ) || preview
      : preview
  }

  protected async readVisibleTerminalState(
    ptyId: string
  ): Promise<RuntimeVisibleTerminalState | null> {
    const generation = this.getPtyLifecycleGeneration(ptyId)
    const pending = this.providerVisibleStateReadsByPtyId.get(ptyId)
    if (pending?.generation === generation) {
      return pending.promise
    }
    let entry: { generation: number; promise: Promise<RuntimeVisibleTerminalState | null> }
    const promise = this.loadVisibleTerminalState(ptyId).finally(() => {
      if (this.providerVisibleStateReadsByPtyId.get(ptyId) === entry) {
        this.providerVisibleStateReadsByPtyId.delete(ptyId)
      }
    })
    entry = { generation, promise }
    this.providerVisibleStateReadsByPtyId.set(ptyId, entry)
    return promise
  }

  protected async loadVisibleTerminalState(
    ptyId: string
  ): Promise<RuntimeVisibleTerminalState | null> {
    if (!this.providerSnapshotPreferredPtys.has(ptyId)) {
      return this.readHeadlessVisibleTerminalState(ptyId)
    }

    const generation = this.getPtyLifecycleGeneration(ptyId)
    const outputSequence = this.getPtyOutputSequence(ptyId)
    const cached = this.readCurrentProviderVisibleState(ptyId)
    if (cached) {
      return cached
    }
    const trackedMode = this.providerModeTrackersByPtyId.get(ptyId)
    if (trackedMode && !trackedMode.isAlternateScreen) {
      const headlessState = await this.readHeadlessVisibleTerminalState(ptyId)
      return headlessState
        ? { ...headlessState, isAlternateScreen: false }
        : {
            lines: [],
            isAlternateScreen: false,
            sequence: outputSequence,
            generation
          }
    }
    return this.captureProviderVisibleState(ptyId)
  }

  /** The provider's last frame while no later output or mode switch has outdated it. */
  protected readCurrentProviderVisibleState(ptyId: string): RuntimeVisibleTerminalState | null {
    const cached = this.providerVisibleStateByPtyId.get(ptyId)
    const trackedMode = this.providerModeTrackersByPtyId.get(ptyId)
    return cached?.generation === this.getPtyLifecycleGeneration(ptyId) &&
      this.getPtyOutputSequence(ptyId) <= cached.sequence &&
      (!trackedMode || trackedMode.isAlternateScreen === cached.isAlternateScreen)
      ? cached
      : null
  }

  /** Asks the provider for its current frame and caches it; null while it cannot give one now. */
  protected async captureProviderVisibleState(
    ptyId: string
  ): Promise<RuntimeVisibleTerminalState | null> {
    const generation = this.getPtyLifecycleGeneration(ptyId)
    if ((this.providerVisibleRetryAtByPtyId.get(ptyId) ?? 0) > Date.now()) {
      return null
    }

    const { snapshot, late } = await this.awaitProviderTerminalBuffer(
      ptyId,
      { scrollbackRows: 0, visibleProjection: true },
      { timeoutMs: VISIBLE_TERMINAL_SNAPSHOT_TIMEOUT_MS }
    )
    if (late && this.ptyLifecycleGenerationById.get(ptyId) === generation) {
      // Why: later reads must not re-await a slow capture; its frame lands in the cache instead.
      this.providerVisibleRetryAtByPtyId.set(ptyId, Number.POSITIVE_INFINITY)
      void late
        .then((landed) => {
          if (this.ptyLifecycleGenerationById.get(ptyId) !== generation) {
            return
          }
          return this.adoptProviderVisibleSnapshot(ptyId, generation, landed)
        })
        .catch(() => {})
      return null
    }
    return this.adoptProviderVisibleSnapshot(ptyId, generation, snapshot)
  }

  private async adoptProviderVisibleSnapshot(
    ptyId: string,
    generation: number,
    snapshot: PtyProviderBufferSnapshot | null
  ): Promise<RuntimeVisibleTerminalState | null> {
    if (!snapshot || this.getPtyLifecycleGeneration(ptyId) !== generation) {
      this.providerVisibleRetryAtByPtyId.set(ptyId, Date.now() + VISIBLE_TERMINAL_SNAPSHOT_RETRY_MS)
      return null
    }
    this.providerVisibleRetryAtByPtyId.delete(ptyId)
    if (this.providerSnapshotsWithLiveModeTransition.has(snapshot)) {
      // Why: the provider frame can predate a mode switch observed while its
      // RPC was pending; the ordered live emulator owns the post-switch grid.
      const liveState = await this.readHeadlessVisibleTerminalState(ptyId)
      if (liveState && liveState.isAlternateScreen === (snapshot.alternateScreen ?? false)) {
        return liveState
      }
    }
    const projection = snapshot.visibleProjection ?? (await this.parseVisibleSnapshot(snapshot))
    if (
      this.getPtyLifecycleGeneration(ptyId) !== generation ||
      this.getPtyOutputSequence(ptyId) > snapshot.seq
    ) {
      return null
    }
    const visibleState: RuntimeVisibleTerminalState = {
      ...projection,
      isAlternateScreen: snapshot.alternateScreen ?? false,
      sequence: snapshot.seq,
      generation
    }
    this.providerVisibleStateByPtyId.set(ptyId, visibleState)
    return visibleState
  }

  protected async readHeadlessVisibleTerminalState(
    ptyId: string
  ): Promise<RuntimeVisibleTerminalState | null> {
    const state = this.headlessTerminals.get(ptyId)
    if (!state) {
      return null
    }
    const generation = this.getPtyLifecycleGeneration(ptyId)
    await state.writeChain
    if (
      this.headlessTerminals.get(ptyId) !== state ||
      this.getPtyLifecycleGeneration(ptyId) !== generation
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

  protected async readCurrentTerminalWaitScreen(
    ptyId: string
  ): Promise<RuntimeVisibleTerminalState | null | undefined> {
    const generation = this.getPtyLifecycleGeneration(ptyId)
    const screen = await withTimeout(
      this.readVisibleTerminalState(ptyId),
      TERMINAL_INTERACTIVE_WAIT_PROBE_TIMEOUT_MS,
      null
    )
    if (generation !== this.getPtyLifecycleGeneration(ptyId)) {
      return undefined
    }
    return screen &&
      screen.generation === generation &&
      screen.sequence >= this.getPtyOutputSequence(ptyId)
      ? screen
      : null
  }

  /** Synchronous visible grid of the live emulator, for tui-idle body evidence. Null when the
   *  model is not the whole screen: a provider-restored partial suffix or a pending hydration. */
  protected readLiveTerminalScreenLines(ptyId: string | null | undefined): string[] | null {
    const state = this.readWholeScreenModel(ptyId)
    // Why unawaited writeChain: callers are synchronous; a grid one chunk behind is re-read next poll.
    return state ? projectTerminalVisibleLines(state.emulator).lines : null
  }

  /** Logical (soft-wraps joined) tail lines of the live emulator, for width-invariant screen checks. */
  protected readLiveTerminalLogicalScreenLines(ptyId: string | null | undefined): string[] | null {
    const state = this.readWholeScreenModel(ptyId)
    // Bounded tail keeps earlier reply rows visible when a narrow resize pushes them above the viewport.
    const proj = state ? projectTerminalTailLines(state.emulator, 200) : null
    return proj ? unwrapTerminalLines(proj.lines, proj.tailRows) : null
  }

  /** The ruled grid only once it has applied every PTY chunk; a lagging grid could miss a new dialog. */
  protected readCaughtUpRuledScreen(ptyId: string): RuledScreen | null {
    return this.headlessTerminals.get(ptyId)?.outputSequence === this.getPtyOutputSequence(ptyId)
      ? this.readRuledScreen(ptyId)
      : null
  }

  /** The settled screen when it proves the tail's blocked text a dialog erased in place (#24187). */
  protected readScreenClearingBlockedTailForPty(ptyId: string): string | null {
    return readScreenClearingBlockedTail({
      lastOutputAt: this.readOutputClockAt(ptyId),
      quiescenceMs: TUI_IDLE_QUIESCENCE_MS,
      agent: () => this.getPaneAgentForTuiIdle(ptyId),
      readScreen: () => this.readCaughtUpRuledScreen(ptyId),
      clearStamp: () => this.clearWaitBlockedStamp(ptyId)
    })
  }

  /** The grid a screen-ruled agent's rule reads: as painted, and only on the PTY's own size. */
  protected readRuledScreen(ptyId: string | null | undefined): RuledScreen | null {
    const state = this.readWholeScreenModel(ptyId)
    if (!ptyId || !state || state.unrepaintedReflowGrid !== undefined) {
      return null
    }
    // Why: a TUI painted for another grid garbles on this one, and a screen rule would refuse it.
    const ptySize = this.getTerminalSize(ptyId)
    const grid = state.emulator.getAppliedSize()
    if (!ptySize || ptySize.cols !== grid.cols || ptySize.rows !== grid.rows) {
      return null
    }
    // Why raw rows, not the read projection: it blanks a composer it takes for a draft, and Cline's
    // placeholder reads as one, so a typed draft and an empty composer would look the same.
    return {
      lines: visibleNonBlankTerminalLines(state.emulator.getVisibleLines()),
      alternateScreen: state.emulator.isAlternateScreen
    }
  }

  protected readWholeScreenModel(ptyId: string | null | undefined): RuntimeHeadlessTerminal | null {
    if (!ptyId) {
      return null
    }
    const state = this.headlessTerminals.get(ptyId)
    if (
      !state ||
      this.providerSnapshotPreferredPtys.has(ptyId) ||
      this.headlessHydrationState.get(ptyId) === 'pending'
    ) {
      return null
    }
    return state
  }

  protected async parseVisibleSnapshot(snapshot: {
    data: string
    cols: number
    rows: number
  }): Promise<RuntimeTerminalProjection> {
    if (snapshot.data.length === 0) {
      return { lines: [] }
    }
    const emulator = new HeadlessEmulator({
      cols: snapshot.cols,
      rows: snapshot.rows,
      scrollback: 0
    })
    try {
      await emulator.write(`\x1b[2J\x1b[3J\x1b[H${snapshot.data}`)
      return projectTerminalVisibleLines(emulator)
    } finally {
      emulator.dispose()
    }
  }

  protected async readRendererVisibleSnapshotLines(
    ptyId: string
  ): Promise<RuntimeTerminalProjection> {
    const controller = this.ptyController
    if (!controller?.serializeBuffer) {
      return { lines: [] }
    }
    if (controller.hasRendererSerializer && !controller.hasRendererSerializer(ptyId)) {
      return { lines: [] }
    }
    try {
      // Raw tails can be blank while full-screen TUIs paint visible cells; ask renderer for the active screen.
      const snapshot = await withTimeout(
        controller.serializeBuffer(ptyId, { scrollbackRows: 0 }),
        VISIBLE_TERMINAL_SNAPSHOT_TIMEOUT_MS,
        null
      )
      if (!snapshot || snapshot.data.length === 0) {
        return { lines: [] }
      }
      return await this.parseVisibleSnapshot(snapshot)
    } catch {
      return { lines: [] }
    }
  }
}
