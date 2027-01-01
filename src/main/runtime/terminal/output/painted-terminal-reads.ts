import type { TerminalScreens, TerminalScreensHost } from './terminal-screens'
import type { ProviderTerminalBuffers } from './provider-terminal-buffers'
import type { RuntimePtyController } from '../lifecycle/runtime-pty-controller-contract'
import type {
  RuntimeTerminalProjection,
  RuntimeTerminalRead
} from '#shared/terminal/runtime/runtime-terminal-contracts'
import type { RuntimeProviderSnapshotReadOptions } from './provider-snapshot-read-options'
import {
  buildVisibleSnapshotReadFallback,
  shouldFallbackToVisibleTerminalSnapshot,
  terminalReadLimit
} from './tail/terminal-tail-read'
import { DEFAULT_TERMINAL_READ_LIMIT } from './tail/terminal-tail-limits'
import { buildPreview } from './tail/terminal-tail-state'
import {
  isPartOfAgentTuiSeed,
  isTooTallForAgentTuiClear
} from '#shared/agent-launch/startup/agent-tui-input-clear'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { projectAnsiSnapshot } from './terminal-snapshot-projection'
import {
  projectTerminalTailLines,
  projectTerminalVisibleLines
} from '../../../daemon/emulation/terminal-screen-projection'
import { VISIBLE_TERMINAL_SNAPSHOT_TIMEOUT_MS } from './provider-snapshot-budget'
import { isNativeWindowsConptyPty } from './terminal-model-query-authority'

type PaintedTerminalReadsHost = Pick<
  TerminalScreensHost,
  'getModel' | 'getLifecycleGeneration' | 'isCurrentGeneration' | 'getOutputSequence' | 'getSize'
> & {
  getController(): RuntimePtyController | null
  isRecoveredWorker(ptyId: string): boolean
  isUnattachedLocalDaemon(ptyId: string): boolean
  /** The launch prompt Orca left in the terminal's composer, until it is sent. */
  getUnsentLaunchDraft(ptyId: string): string | undefined
}

/** Terminal reads and previews from the painted screen, where the byte tail cannot show it. */
export class PaintedTerminalReads {
  constructor(
    private readonly host: PaintedTerminalReadsHost,
    private readonly screens: TerminalScreens,
    private readonly providerBuffers: ProviderTerminalBuffers
  ) {}

  async preview(ptyId: string, preview: string): Promise<string> {
    const knownAlternateScreen = this.screens.isAlternate(ptyId)
    const providerModeUnknown = this.screens.isModeUnknown(ptyId)
    if (!providerModeUnknown && !knownAlternateScreen && !this.host.getModel(ptyId)) {
      return preview
    }
    const visibleState = await this.screens.readVisible(ptyId)
    if (!knownAlternateScreen && !visibleState?.isAlternateScreen) {
      return preview
    }
    let projection: RuntimeTerminalProjection = visibleState ?? { lines: [] }
    if (projection.lines.length === 0) {
      projection = await this.readRendererVisible(ptyId)
    }
    return projection.lines.length > 0 ? buildPreview(projection.lines, '') : preview
  }

  async withFallback(
    ptyId: string,
    read: RuntimeTerminalRead,
    opts: { cursor?: number; limit?: number } = {},
    providerSnapshot: RuntimeProviderSnapshotReadOptions = {}
  ): Promise<RuntimeTerminalRead> {
    if (typeof opts.cursor === 'number') {
      return read
    }
    const blankFallback = shouldFallbackToVisibleTerminalSnapshot(read, opts)
    const recoveredWorkerFallback = read.tail.length === 0 && this.host.isRecoveredWorker(ptyId)
    // Why: a live daemon session no pane ever attached has ingested zero bytes,
    // so only the provider holds its screen. Unprovable state stays empty.
    const neverAttachedProviderFallback =
      read.tail.length === 0 && !recoveredWorkerFallback && this.host.isUnattachedLocalDaemon(ptyId)
    if (recoveredWorkerFallback || neverAttachedProviderFallback) {
      const providerProjection = await this.readProviderTail(ptyId, opts.limit, providerSnapshot)
      if (providerProjection.lines.length > 0) {
        return this.overScreen(ptyId, read, providerProjection, opts.limit)
      }
    }
    const knownAlternateScreen = this.screens.isAlternate(ptyId)
    const providerModeUnknown = this.screens.isModeUnknown(ptyId)
    const conpty = isNativeWindowsConptyPty(ptyId)
    if (
      !blankFallback &&
      !recoveredWorkerFallback &&
      !providerModeUnknown &&
      !knownAlternateScreen &&
      !conpty &&
      !this.host.getModel(ptyId)
    ) {
      return read
    }
    const visibleState = await this.screens.readVisible(ptyId)
    if (
      !blankFallback &&
      !recoveredWorkerFallback &&
      !knownAlternateScreen &&
      !visibleState?.isAlternateScreen
    ) {
      return conpty ? await this.withConptyTail(ptyId, read, opts.limit, providerSnapshot) : read
    }
    let projection: RuntimeTerminalProjection = visibleState ?? { lines: [] }
    if (projection.lines.length === 0) {
      projection = await this.readRendererVisible(ptyId)
    }
    if (projection.lines.length === 0) {
      return read
    }
    return this.overScreen(ptyId, read, projection, opts.limit)
  }

  /** The read with its tail, rows and draft taken from the painted screen. */
  overScreen(
    ptyId: string,
    read: RuntimeTerminalRead,
    projection: RuntimeTerminalProjection,
    limit: number | undefined
  ): RuntimeTerminalRead {
    const { composerScrolledPart, ...whole } = projection
    const launchDraft =
      composerScrolledPart === undefined ? undefined : this.host.getUnsentLaunchDraft(ptyId)
    // A scrolled box counts wrapped rows; a phone sizes its clear by the launch draft it holds instead.
    const clearable =
      composerScrolledPart !== undefined &&
      launchDraft !== undefined &&
      !isTooTallForAgentTuiClear(launchDraft) &&
      isPartOfAgentTuiSeed(composerScrolledPart, launchDraft)
    return buildVisibleSnapshotReadFallback(read, clearable ? whole : projection, limit)
  }

  // ConPTY absolute cursor paints overwrite text that raw tails retain, including ghost PSReadLine predictions; read rendered cells.
  private async withConptyTail(
    ptyId: string,
    read: RuntimeTerminalRead,
    limit: number | undefined,
    providerSnapshot: RuntimeProviderSnapshotReadOptions
  ): Promise<RuntimeTerminalRead> {
    const projection = await this.readRenderedTail(ptyId, limit, providerSnapshot)
    return projection.lines.length > 0 ? this.overScreen(ptyId, read, projection, limit) : read
  }

  private async readRenderedTail(
    ptyId: string,
    limit: number | undefined,
    providerSnapshot: RuntimeProviderSnapshotReadOptions
  ): Promise<RuntimeTerminalProjection> {
    // Over-fetch a screen so blank rows below the prompt cannot consume the requested nonblank line count.
    const rowLimit =
      terminalReadLimit(limit, DEFAULT_TERMINAL_READ_LIMIT) + (this.host.getSize(ptyId)?.rows ?? 0)
    const state = this.screens.wholeModel(ptyId)
    // A zero-scrollback mirror (daemon owns scrollback) can only prove the visible screen; tails need the provider.
    if (!state || (state.providerOwnsScrollback && !providerSnapshot.visibleScreenOnly)) {
      const providerProjection = await this.readProviderTail(ptyId, rowLimit, {
        timeoutMs: VISIBLE_TERMINAL_SNAPSHOT_TIMEOUT_MS,
        ...providerSnapshot
      })
      if (!state || providerProjection.lines.length > 0) {
        return providerProjection
      }
    }
    const generation = this.host.getLifecycleGeneration(ptyId)
    await state.writeChain
    if (
      state.emulator.hasWriteGap ||
      this.host.getModel(ptyId) !== state ||
      this.host.getLifecycleGeneration(ptyId) !== generation
    ) {
      return { lines: [] }
    }
    return providerSnapshot.visibleScreenOnly
      ? projectTerminalVisibleLines(state.emulator)
      : projectTerminalTailLines(state.emulator, rowLimit)
  }

  async readProviderTail(
    ptyId: string,
    limit: number | undefined,
    snapshotOptions: RuntimeProviderSnapshotReadOptions = {}
  ): Promise<RuntimeTerminalProjection> {
    const generation = this.host.getLifecycleGeneration(ptyId)
    const lineLimit = terminalReadLimit(limit, DEFAULT_TERMINAL_READ_LIMIT)
    const snapshot = await this.providerBuffers.serialize(
      ptyId,
      snapshotOptions.visibleScreenOnly
        ? { scrollbackRows: 0, visibleProjection: true }
        : { scrollbackRows: lineLimit },
      snapshotOptions
    )
    if (!snapshot) {
      return { lines: [] }
    }
    const projection = snapshotOptions.visibleScreenOnly
      ? (snapshot.visibleProjection ?? (await projectAnsiSnapshot(snapshot)))
      : await projectAnsiSnapshot(snapshot, lineLimit)
    // Live bytes ordered after the provider frame make that frame stale.
    return projection &&
      this.host.isCurrentGeneration(ptyId, generation) &&
      this.host.getOutputSequence(ptyId) <= snapshot.seq
      ? projection
      : { lines: [] }
  }

  private async readRendererVisible(ptyId: string): Promise<RuntimeTerminalProjection> {
    const controller = this.host.getController()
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
      return (snapshot && (await projectAnsiSnapshot(snapshot))) ?? { lines: [] }
    } catch {
      return { lines: [] }
    }
  }
}
