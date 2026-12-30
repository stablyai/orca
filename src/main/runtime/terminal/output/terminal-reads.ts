import type { RuntimeTerminalRead } from '#shared/terminal/runtime/runtime-terminal-contracts'
import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { readStructuredWorkerTerminal } from '../../orchestration/terminal-authority/structured-sessions/structured-worker-terminal-read'
import type { TerminalHandleLeaf, TerminalHandlePty } from '../identity/terminal-handle-records'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import type { SavedPaneOutput } from '../recovery/saved-pane-output'
import { readSleptAgentTerminal } from '../recovery/slept-agent-terminal-read'
import { getTerminalState } from '../wait/terminal-wait-results'
import type { PaintedTerminalReads } from './painted-terminal-reads'
import type { RuntimeProviderSnapshotReadOptions } from './provider-snapshot-read-options'
import {
  buildVisibleSnapshotReadFallback,
  labelTerminalReadSource,
  readTerminalTail
} from './tail/terminal-tail-read'
import {
  applyRestoredTerminalTailSeedToTargets,
  restoredTerminalTailSeedAllowed
} from './tail/terminal-tail-restore-seed'
import type { TerminalScreens } from './terminal-screens'

export type TerminalReadsHost = {
  getOrchestrationDb(): OrchestrationDb | null
  /** The kept output of a handle that names a slept agent. */
  sleptAgentHandle(handle: string): Parameters<typeof readSleptAgentTerminal>[1] | null
  getLivePtyForHandle(handle: string): TerminalHandlePty | null
  /** Throws when the handle no longer names a pane. */
  getLiveLeafForHandle(handle: string): TerminalHandleLeaf
  assertHandleTargetsPty(handle: string, expectedPtyId: string): void
  readPty(
    handle: string,
    pty: RuntimePtyWorktreeRecord,
    opts: { cursor?: number; limit?: number }
  ): RuntimeTerminalRead
}

/** Reads a terminal's output by handle: running, asleep, not started yet, or a structured worker's journal. */
export class TerminalReads {
  constructor(
    private readonly host: TerminalReadsHost,
    private readonly painted: PaintedTerminalReads,
    private readonly screens: TerminalScreens,
    private readonly savedOutput: SavedPaneOutput
  ) {}

  async read(
    handle: string,
    opts: { cursor?: number; limit?: number; screen?: boolean; attributes?: boolean } = {},
    providerSnapshot: RuntimeProviderSnapshotReadOptions = {}
  ): Promise<RuntimeTerminalRead> {
    // Structured workers have no PTY/leaf; read their journal before PTY lookup can falsely call the handle stale.
    const structured = await readStructuredWorkerTerminal({
      handle,
      db: this.host.getOrchestrationDb(),
      ...(opts.cursor === undefined ? {} : { cursor: opts.cursor }),
      ...(opts.limit === undefined ? {} : { limit: opts.limit })
    })
    if (structured) {
      // `screen` asks for a rendered grid; there is none, and the journal is the whole record.
      return { ...structured, source: opts.screen ? 'screen-unavailable' : 'stream' }
    }
    // A slept agent reads as idle, without waking.
    const slept = this.host.sleptAgentHandle(handle)
    if (slept) {
      return readSleptAgentTerminal(handle, slept, opts, (pty) =>
        this.host.readPty(handle, pty, opts)
      )
    }
    const pty = this.host.getLivePtyForHandle(handle)
    if (pty) {
      const read = this.host.readPty(handle, pty.pty, opts)
      const visibleRead = opts.screen
        ? await this.readRenderedScreen(pty.pty.ptyId, read, opts)
        : await this.painted.withFallback(pty.pty.ptyId, read, opts, providerSnapshot)
      this.host.assertHandleTargetsPty(handle, pty.pty.ptyId)
      return labelTerminalReadSource(visibleRead)
    }

    let { leaf } = this.host.getLiveLeafForHandle(handle)
    // Reading a saved pane with no terminal must not start its agent (#79154).
    if (!leaf.ptyId && restoredTerminalTailSeedAllowed(leaf)) {
      const unstarted = leaf
      const saved = await this.savedOutput.load(unstarted)
      // The pane can start or be republished while its saved output loads.
      leaf = this.host.getLiveLeafForHandle(handle).leaf
      if (saved && !leaf.ptyId) {
        applyRestoredTerminalTailSeedToTargets(null, [leaf], saved)
      }
    }
    const read = readTerminalTail({
      handle,
      status: getTerminalState(leaf),
      previewLines: leaf.tailBuffer,
      completedLines: leaf.tailTranscriptBuffer,
      partialLine: leaf.tailPartialLine,
      completedLineCount: leaf.tailLinesTotal,
      bufferTruncated: leaf.tailTruncated,
      cursor: opts.cursor,
      limit: opts.limit
    })
    if (!leaf.ptyId) {
      return { ...read, source: opts.screen ? 'screen-unavailable' : 'stream' }
    }
    const visibleRead = opts.screen
      ? await this.readRenderedScreen(leaf.ptyId, read, opts)
      : await this.painted.withFallback(leaf.ptyId, read, opts, providerSnapshot)
    this.host.assertHandleTargetsPty(handle, leaf.ptyId)
    return labelTerminalReadSource(visibleRead)
  }

  private async readRenderedScreen(
    ptyId: string,
    read: RuntimeTerminalRead,
    opts: { limit?: number; attributes?: boolean }
  ): Promise<RuntimeTerminalRead> {
    const visibleState = await this.screens.readVisible(ptyId, opts.attributes)
    const projection =
      visibleState ??
      (await this.painted.readProviderTail(ptyId, opts.limit, {
        visibleScreenOnly: true,
        attributes: opts.attributes
      }))
    if (projection.lines.length === 0 && !(opts.attributes && projection.cursor)) {
      return { ...read, source: 'screen-unavailable' }
    }
    return buildVisibleSnapshotReadFallback(
      read,
      projection.lines,
      opts.limit,
      projection.draft,
      projection.tailRows,
      projection.cursor
    )
  }
}
