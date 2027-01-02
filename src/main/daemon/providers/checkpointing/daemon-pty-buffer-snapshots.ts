import { setTimeout as delay } from 'node:timers/promises'
import { normalizeDesktopTerminalSnapshotRows } from '#shared/terminal/replay/terminal-scrollback-policy'
import { parseTerminalKittyKeyboardFlags } from '#shared/terminal/protocol/input-modes/terminal-kitty-keyboard-flags'
import { boundSnapshot } from './daemon-durable-history-snapshot'
import { RecentRestores } from './daemon-recent-restores'
import type { CheckpointAdmission } from './daemon-checkpoint-admission'
import type { CheckpointNeeds } from './daemon-checkpoint-needs'
import type { DeepSaveSlot } from './daemon-deep-save-slot'
import type { CheckpointSessionQueue } from './daemon-checkpoint-session-queue'
import type { DaemonPtyCheckpointPersistence } from './daemon-pty-checkpoint-persistence'
import type { HistoryReader } from '../../history/restoration/history-reader'
import type { HistoryManager } from '../../history/storage/history-manager'
import { SNAPSHOT_SERIALIZER_FIDELITY_DAEMON_PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import { parseSavedKittyImages, type SavedKittyImage } from '../../emulation/kitty-image-screens'
import { DAEMON_SESSION_SCROLLBACK_ROWS } from '../../sessions/daemon-session-scrollback-window'
import type { GetSnapshotResult } from '../../protocol/daemon-rpc-contract'
import type {
  TerminalSnapshot,
  TerminalVisibleProjectionSnapshot
} from '../../protocol/terminal-snapshot'
import type {
  PtyProviderBufferSnapshot,
  PtyProviderBufferSnapshotOptions
} from '../../../providers/pty/provider-contract'
import { attachingRendererViewPtys } from '../../../providers/pty/restore-priority'
import type { DaemonClient } from '../../transport/client/daemon-client'

const DURABLE_HISTORY_OVERLAY_DEADLINE_MS = 5_000
// With the wait for other deep terminals; ten of them took under 9 s at the slowest measured.
const DEEP_OVERLAY_DEADLINE_MS = 15_000

type BufferSnapshotsParts = {
  client: Pick<DaemonClient, 'protocolVersion' | 'request' | 'supportsVisibleProjectionSnapshot'>
  historyManager: HistoryManager | null
  historyReader: HistoryReader | null
  needs: CheckpointNeeds
  admission: CheckpointAdmission
  deepSaves: DeepSaveSlot
  queue: CheckpointSessionQueue
  checkpoints: Pick<DaemonPtyCheckpointPersistence, 'takeSnapshotAndCheckpoint'>
}

/** Reads a session's screen, deepened with the history kept on disk. */
export class DaemonPtyBufferSnapshots {
  private readonly recentRestores = new RecentRestores()

  constructor(private readonly parts: BufferSnapshotsParts) {}

  get supportsAuthoritativeBufferSnapshots(): boolean {
    return this.parts.client.protocolVersion >= SNAPSHOT_SERIALIZER_FIDELITY_DAEMON_PROTOCOL_VERSION
  }

  supportsVisibleProjectionSnapshot(): boolean {
    return this.parts.client.supportsVisibleProjectionSnapshot()
  }

  async getBufferSnapshot(
    id: string,
    opts: PtyProviderBufferSnapshotOptions = {}
  ): Promise<PtyProviderBufferSnapshot | null> {
    if (!this.supportsAuthoritativeBufferSnapshots) {
      return null
    }
    try {
      const visibleProjection = opts.visibleProjection && this.supportsVisibleProjectionSnapshot()
      const scrollbackRows = opts.visibleProjection
        ? 0
        : normalizeDesktopTerminalSnapshotRows(opts.scrollbackRows)
      const { snapshot } = await this.parts.client.request<
        GetSnapshotResult<TerminalSnapshot | TerminalVisibleProjectionSnapshot>
      >('getSnapshot', {
        sessionId: id,
        ...(scrollbackRows !== undefined ? { scrollbackRows } : {}),
        ...(visibleProjection ? { visibleProjection: true } : {})
      })
      // Older v19 snapshots lack the absolute sequence needed to reconcile data queued on the other socket.
      if (!snapshot || typeof snapshot.outputSequence !== 'number') {
        return null
      }
      if ('visibleProjection' in snapshot) {
        return visibleProjection ? this.toProviderBufferSnapshot(snapshot) : null
      }
      const restored =
        this.parts.historyManager &&
        this.parts.historyReader &&
        (scrollbackRows === undefined || scrollbackRows > DAEMON_SESSION_SCROLLBACK_ROWS)
          ? await this.overlayDurableRestoreSnapshot(id, snapshot, scrollbackRows)
          : snapshot
      return this.toProviderBufferSnapshot(restored)
    } catch {
      return null
    }
  }

  async getImages(sessionId: string, paintedSeq?: number): Promise<SavedKittyImage[]> {
    try {
      const { images } = await this.parts.client.request<{ images?: unknown }>('getImages', {
        sessionId,
        paintedSeq
      })
      return parseSavedKittyImages(images)
    } catch {
      return []
    }
  }

  private toProviderBufferSnapshot(
    snapshot: TerminalSnapshot | TerminalVisibleProjectionSnapshot
  ): PtyProviderBufferSnapshot | null {
    if (typeof snapshot.outputSequence !== 'number') {
      return null
    }
    const kittyKeyboardFlags = parseTerminalKittyKeyboardFlags(snapshot.modes.kittyKeyboardFlags)
    return {
      ...('visibleProjection' in snapshot
        ? { data: '', visibleProjection: snapshot.visibleProjection }
        : {
            data: snapshot.rehydrateSequences + snapshot.snapshotAnsi,
            frameRestoreAnsi: snapshot.frameRestoreAnsi,
            scrollbackAnsi: snapshot.scrollbackAnsi,
            oscLinks: snapshot.oscLinks,
            ...(snapshot.pendingEscapeTailAnsi
              ? { pendingEscapeTailAnsi: snapshot.pendingEscapeTailAnsi }
              : {})
          }),
      cols: snapshot.cols,
      rows: snapshot.rows,
      cwd: snapshot.cwd,
      lastTitle: snapshot.lastTitle,
      seq: snapshot.outputSequence,
      source: 'headless',
      alternateScreen: snapshot.modes.alternateScreen,
      // Preserve known zero keyboard flags; absence means the source cannot report them.
      ...(kittyKeyboardFlags !== undefined ? { kittyKeyboardFlags } : {}),
      ...(snapshot.terminalOwner ? { terminalOwner: snapshot.terminalOwner } : {})
    }
  }

  async overlayDurableRestoreSnapshot(
    sessionId: string,
    liveSnapshot: NonNullable<GetSnapshotResult['snapshot']>,
    scrollbackRows?: number
  ): Promise<NonNullable<GetSnapshotResult['snapshot']>> {
    if (!this.parts.historyManager?.hasWriter(sessionId) || !this.parts.historyReader) {
      return liveSnapshot
    }
    // Reject redundant compaction work rather than growing a queue behind stalled history I/O.
    if (this.parts.queue.isSaturated(sessionId)) {
      return liveSnapshot
    }
    const recent = this.recentRestores.take(sessionId, liveSnapshot, scrollbackRows)
    if (recent) {
      return recent
    }
    if (this.parts.deepSaves.isDeep(sessionId)) {
      return await this.overlayDeepSnapshot(sessionId, liveSnapshot, scrollbackRows)
    }
    // Reserve before enqueueing: simultaneous mounts and abandoned waits must count until writes settle.
    // Wait for a slot: the live snapshot alone holds only the last DAEMON_SESSION_SCROLLBACK_ROWS rows.
    const startedAt = performance.now()
    const admitted = await this.parts.admission.admitWithin(
      sessionId,
      DURABLE_HISTORY_OVERLAY_DEADLINE_MS,
      attachingRendererViewPtys.has(sessionId)
    )
    if (!admitted) {
      this.reportOverlayDeadline(sessionId)
      return liveSnapshot
    }
    const rebuiltMeanwhile = this.recentRestores.take(sessionId, liveSnapshot, scrollbackRows)
    if (rebuiltMeanwhile) {
      this.parts.admission.release(sessionId)
      return rebuiltMeanwhile
    }
    // Bound this session's reattach wait; timed-out compaction still commits durable history.
    return await this.parts.queue.runWithDeadline(
      sessionId,
      async () => {
        try {
          return await this.compactDurableRestoreSnapshot(sessionId, liveSnapshot, scrollbackRows)
        } finally {
          this.parts.admission.release(sessionId)
          this.parts.admission.overlayDeadlineWarned.delete(sessionId)
        }
      },
      Math.max(0, DURABLE_HISTORY_OVERLAY_DEADLINE_MS - (performance.now() - startedAt)),
      liveSnapshot,
      { onDeadline: () => this.reportOverlayDeadline(sessionId) }
    )
  }

  /** Queue first, slot second, as Sleep does, or the two could wait for each other. */
  private async overlayDeepSnapshot(
    sessionId: string,
    liveSnapshot: TerminalSnapshot,
    scrollbackRows?: number
  ): Promise<TerminalSnapshot> {
    const waiting = new AbortController()
    const giveUpAfter = async (ms: number): Promise<TerminalSnapshot> => {
      await delay(ms, undefined, { ref: false, signal: waiting.signal })
      this.reportOverlayDeadline(sessionId)
      return liveSnapshot
    }
    const slotDeadline = Promise.withResolvers<TerminalSnapshot>()
    const work = this.parts.queue.run(sessionId, async () => {
      const shown = attachingRendererViewPtys.has(sessionId)
      const release = await this.parts.deepSaves.take(sessionId, shown)
      giveUpAfter(DURABLE_HISTORY_OVERLAY_DEADLINE_MS).then(slotDeadline.resolve, () => {})
      try {
        return (
          this.recentRestores.take(sessionId, liveSnapshot, scrollbackRows) ??
          (await this.compactDurableRestoreSnapshot(sessionId, liveSnapshot, scrollbackRows, true))
        )
      } finally {
        release()
        this.parts.admission.overlayDeadlineWarned.delete(sessionId)
      }
    })
    try {
      return await Promise.race([work, slotDeadline.promise, giveUpAfter(DEEP_OVERLAY_DEADLINE_MS)])
    } finally {
      waiting.abort()
    }
  }

  private reportOverlayDeadline(sessionId: string): void {
    if (!this.parts.admission.overlayDeadlineWarned.has(sessionId)) {
      this.parts.admission.overlayDeadlineWarned.add(sessionId)
      console.warn('[history] durable snapshot overlay deadline exceeded:', sessionId)
    }
  }

  private async compactDurableRestoreSnapshot(
    sessionId: string,
    liveSnapshot: NonNullable<GetSnapshotResult['snapshot']>,
    scrollbackRows?: number,
    holdsDeepSlot = false
  ): Promise<NonNullable<GetSnapshotResult['snapshot']>> {
    // A writer can disappear while queued. Leave pending output for the next successful attach or Sleep.
    if (!this.parts.historyManager?.hasWriter(sessionId) || !this.parts.historyReader) {
      return liveSnapshot
    }
    try {
      // Compact before reading to avoid racing the periodic checkpoint and creating a sequence gap.
      const checkpoint = await this.parts.checkpoints.takeSnapshotAndCheckpoint(sessionId, {
        teardown: false,
        holdsDeepSlot,
        forceLiveSnapshot: this.parts.needs.live.has(sessionId),
        requireContinuityProof: this.parts.needs.continuity.has(sessionId)
      })
      if (checkpoint.checkpoint === 'committed') {
        this.parts.needs.full.delete(sessionId)
      }
      if (checkpoint.checkpoint !== 'committed' || !checkpoint.snapshot) {
        return checkpoint.snapshot ?? liveSnapshot
      }
      if (scrollbackRows === undefined) {
        this.recentRestores.keep(sessionId, liveSnapshot, checkpoint.snapshot)
      }
      return scrollbackRows !== undefined && checkpoint.snapshot.scrollbackLines > scrollbackRows
        ? await boundSnapshot(checkpoint.snapshot, scrollbackRows)
        : checkpoint.snapshot
    } catch (error) {
      console.warn('[history] durable snapshot overlay failed:', sessionId, error)
      return liveSnapshot
    }
  }
}
