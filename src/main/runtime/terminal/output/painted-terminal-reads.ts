import type { TerminalScreens, TerminalScreensHost } from './terminal-screens'
import type { ProviderTerminalBuffers } from './provider-terminal-buffers'
import type { RuntimePtyController } from '../lifecycle/runtime-pty-controller-contract'
import type {
  RuntimeTerminalProjection,
  RuntimeTerminalRead
} from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { RuntimeProviderSnapshotReadOptions } from './provider-snapshot-read-options'
import {
  buildVisibleSnapshotReadFallback,
  shouldFallbackToVisibleTerminalSnapshot,
  terminalReadLimit
} from './tail/terminal-tail-read'
import { DEFAULT_TERMINAL_READ_LIMIT } from './tail/terminal-tail-limits'
import { buildPreview } from './tail/terminal-tail-state'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import { projectAnsiSnapshot } from './terminal-snapshot-projection'
import {
  projectTerminalTailLines,
  projectTerminalVisibleLines
} from '../../../daemon/emulation/terminal-screen-projection'
import { VISIBLE_TERMINAL_SNAPSHOT_TIMEOUT_MS } from './provider-snapshot-budget'
import { isNativeWindowsConptyPty } from './terminal-model-query-authority'

export type PaintedTerminalReadsHost = Pick<
  TerminalScreensHost,
  'getModel' | 'getLifecycleGeneration' | 'isCurrentGeneration' | 'getOutputSequence' | 'getSize'
> & {
  getController(): RuntimePtyController | null
  isRecoveredWorker(ptyId: string): boolean
  isUnattachedLocalDaemon(ptyId: string): boolean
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
        return buildVisibleSnapshotReadFallback(
          read,
          providerProjection.lines,
          opts.limit,
          providerProjection.draft,
          providerProjection.tailRows
        )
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
    return buildVisibleSnapshotReadFallback(
      read,
      projection.lines,
      opts.limit,
      projection.draft,
      projection.tailRows
    )
  }

  // ConPTY absolute cursor paints overwrite text that raw tails retain, including ghost PSReadLine predictions; read rendered cells.
  private async withConptyTail(
    ptyId: string,
    read: RuntimeTerminalRead,
    limit: number | undefined,
    providerSnapshot: RuntimeProviderSnapshotReadOptions
  ): Promise<RuntimeTerminalRead> {
    const projection = await this.readRenderedTail(ptyId, limit, providerSnapshot)
    return projection.lines.length > 0
      ? buildVisibleSnapshotReadFallback(
          read,
          projection.lines,
          limit,
          projection.draft,
          projection.tailRows
        )
      : read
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
      {
        scrollbackRows: snapshotOptions.visibleScreenOnly ? 0 : lineLimit,
        ...(snapshotOptions.visibleScreenOnly && !snapshotOptions.attributes
          ? { visibleProjection: true as const }
          : {})
      },
      snapshotOptions
    )
    if (snapshot) {
      const { visibleScreenOnly, attributes } = snapshotOptions
      const projection =
        visibleScreenOnly && !attributes && snapshot.visibleProjection
          ? snapshot.visibleProjection
          : await projectAnsiSnapshot(
              snapshot,
              visibleScreenOnly ? undefined : lineLimit,
              attributes
            )
      // Live bytes ordered after the provider frame make that frame stale.
      if (
        projection &&
        (!attributes || projection.cursor) &&
        this.host.isCurrentGeneration(ptyId, generation) &&
        this.host.getOutputSequence(ptyId) <= snapshot.seq
      ) {
        return projection
      }
    }
    if (
      snapshotOptions.attributes &&
      this.host.isCurrentGeneration(ptyId, generation) &&
      !this.screens.isModeUnknown(ptyId) &&
      !this.screens.isAlternate(ptyId)
    ) {
      return (await this.screens.readModelVisible(ptyId, true)) ?? { lines: [] }
    }
    return { lines: [] }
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
