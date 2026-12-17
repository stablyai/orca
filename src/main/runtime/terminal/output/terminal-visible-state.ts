import { PendingHeadlessTerminal } from './headless-emulator-gate'
import { ProviderVisibleState } from './provider-visible-state'
import { TERMINAL_INTERACTIVE_WAIT_PROBE_TIMEOUT_MS } from '../wait/terminal-interactive-probe-budget'
import type { RuntimeTerminalProjection } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import { buildPreview } from './tail/terminal-tail-state'
import { MAX_PREVIEW_LINES } from './tail/terminal-tail-limits'
import type {
  RuntimeHeadlessTerminal,
  RuntimeVisibleTerminalState
} from '../records/runtime-terminal-state-records'
import { VISIBLE_TERMINAL_SNAPSHOT_TIMEOUT_MS } from './provider-snapshot-budget'
import {
  projectTerminalRows,
  projectTerminalTailLines,
  projectTerminalVisibleLines
} from '../../../daemon/emulation/terminal-screen-projection'
import { unwrapTerminalLines } from '../wait/claude-model-wait-screen'
import type { RuledScreen } from '../wait/screen-input-veto'
import { readScreenClearingBlockedTail } from '../wait/blocked-tail-screen-clear'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'

export abstract class OrcaRuntimeWithVisibleSnapshotPreview extends ProviderVisibleState {
  protected async visibleSnapshotPreview(ptyId: string, preview: string): Promise<string> {
    const knownAlternateScreen = this.isTerminalAlternateScreen(ptyId)
    const providerModeUnknown =
      this.providerSnapshotPreferredPtys.has(ptyId) && !this.providerModeTrackersByPtyId.has(ptyId)
    if (!providerModeUnknown && !knownAlternateScreen && !this.headlessEmulatorGate.has(ptyId)) {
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
    const generation = this.getPtyLifecycleGeneration(ptyId)
    const model = this.headlessEmulatorGate.get(ptyId)
    if (model instanceof PendingHeadlessTerminal) {
      const state = await model.ready.promise
      await state?.writeChain
      if (
        this.ptyLifecycleGenerationById.get(ptyId) !== generation ||
        (state && this.headlessTerminals.get(ptyId) !== state)
      ) {
        return null
      }
    }
    if (!this.providerSnapshotPreferredPtys.has(ptyId)) {
      return this.readHeadlessVisibleTerminalState(ptyId)
    }

    const cached = this.readCurrentProviderVisibleState(ptyId)
    if (cached) {
      return cached
    }
    const trackedMode = this.providerModeTrackersByPtyId.get(ptyId)
    if (trackedMode && !trackedMode.isAlternateScreen && this.hasUsableHeadlessProjection(ptyId)) {
      const headlessState = await this.readHeadlessVisibleTerminalState(ptyId)
      return headlessState ? { ...headlessState, isAlternateScreen: false } : null
    }
    return this.captureProviderVisibleState(ptyId)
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

  /** The ruled grid only once it has applied every PTY chunk and exited synchronized output. */
  protected readCaughtUpRuledScreen(ptyId: string): RuledScreen | null {
    const state = this.headlessTerminals.get(ptyId)
    return state?.outputSequence === this.getPtyOutputSequence(ptyId) &&
      !state.emulator.isSynchronizedOutput
      ? this.readRuledScreen(ptyId)
      : null
  }

  /** The caught-up screen when it proves the tail's blocked text was erased in place (#24187, #55072). */
  protected readScreenClearingBlockedTailForPty(ptyId: string): string | null {
    return readScreenClearingBlockedTail({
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
      ...projectTerminalRows(state.emulator.getVisibleRows()),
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
        this.serializeRendererTerminalBuffer(ptyId, { scrollbackRows: 0 }),
        VISIBLE_TERMINAL_SNAPSHOT_TIMEOUT_MS,
        null
      )
      if (!snapshot?.data || (snapshot.seq ?? 0) !== this.getPtyOutputSequence(ptyId)) {
        return { lines: [] }
      }
      return (await this.parseVisibleSnapshot(snapshot)) ?? { lines: [] }
    } catch {
      return { lines: [] }
    }
  }
}
