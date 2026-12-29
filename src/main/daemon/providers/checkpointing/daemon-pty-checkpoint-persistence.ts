import { retryWindowsFileOperationAsync } from '#shared/file-write/windows-retry-file-operations'
import { foldDurableHistorySnapshot } from './daemon-durable-history-snapshot'
import { foldOnSleptScreen, sleptScreenAfter } from './daemon-slept-screen-fold'
import type { CheckpointNeeds } from './daemon-checkpoint-needs'
import { readDaemonLiveSleepCwd } from '../adapter/daemon-live-sleep-cwd'
import type { DaemonPtySessions } from '../adapter/daemon-pty-sessions'
import type { SnapshotCheckpointResult } from '../adapter/daemon-pty-adapter-options'
import {
  TerminalHistoryLockedError,
  type HistoryReader
} from '../../history/restoration/history-reader'
import type { HistoryManager } from '../../history/storage/history-manager'
import type { KeptOutputBatch } from '../../history/storage/terminal-history-session-writer'
import type { HistoryCheckpointResult } from '../../history/storage/terminal-history-manager-options'
import type { TerminalSnapshot } from '../../protocol/terminal-snapshot'
import type { GetSnapshotResult, TakePendingOutputResult } from '../../protocol/daemon-rpc-contract'
import { TAKE_PENDING_OUTPUT_PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import type { DaemonClient } from '../../transport/client/daemon-client'

// First version whose every build reports drainedRecords; without them a rotation keeps only live rows.
const DRAINED_RECORDS_PROTOCOL_VERSION = 34

type CheckpointPersistenceParts = {
  client: Pick<DaemonClient, 'protocolVersion' | 'request'>
  historyManager: HistoryManager | null
  historyReader: HistoryReader | null
  needs: CheckpointNeeds
  sessions: Pick<DaemonPtySessions, 'wslDistros'>
  markSessionDirty: (sessionId: string) => void
}

function isOwed(checkpoint: HistoryCheckpointResult): boolean {
  return checkpoint === 'retryable' || checkpoint === 'not-written'
}

/** Moves one session's output from the daemon into its history on disk. */
export class DaemonPtyCheckpointPersistence {
  /** A WSL bridge shell's folder read before a final checkpoint (Sleep or quit); that checkpoint keeps it. */
  readonly probedShellCwds = new Map<string, string>()

  constructor(private readonly parts: CheckpointPersistenceParts) {}

  // Defer without appending so cooldown preserves a consistent log prefix; keep the session dirty for retry.
  async writeSessionCheckpoint(
    sessionId: string,
    opts: { final: boolean; teardown: boolean }
  ): Promise<'done' | 'deferred'> {
    if (this.parts.client.protocolVersion < TAKE_PENDING_OUTPUT_PROTOCOL_VERSION) {
      const result = await this.parts.client.request<GetSnapshotResult>('getSnapshot', {
        sessionId
      })
      if (result.snapshot && this.parts.historyManager) {
        const checkpoint = await this.parts.historyManager.checkpoint(sessionId, result.snapshot)
        return isOwed(checkpoint) ? 'deferred' : 'done'
      }
      return 'done'
    }
    if (opts.final || this.parts.needs.full.has(sessionId) || this.owesDamagedSave(sessionId)) {
      if (!opts.final && this.parts.needs.isCoolingDown(sessionId)) {
        return 'deferred'
      }
      // Drain and snapshot atomically so warm reattach cannot append records already in the checkpoint.
      const checkpoint = await this.takeSnapshotAndCheckpoint(sessionId, {
        teardown: opts.teardown,
        forceLiveSnapshot: this.parts.needs.live.has(sessionId),
        requireContinuityProof: this.parts.needs.continuity.has(sessionId)
      })
      if (checkpoint.checkpoint === 'not-written') {
        return 'deferred'
      }
      if (checkpoint.checkpoint === 'retryable') {
        this.parts.needs.full.add(sessionId)
        return 'deferred'
      }
      this.parts.needs.full.delete(sessionId)
      this.parts.needs.live.delete(sessionId)
      this.parts.needs.continuity.delete(sessionId)
      return 'done'
    }
    const take = await this.parts.client.request<TakePendingOutputResult | null>(
      'takePendingOutput',
      {
        sessionId
      }
    )
    if (!take) {
      return 'done'
    }
    if (take.overflowed) {
      // Dropped records leave a log gap; re-anchor with a full snapshot.
      if (this.parts.needs.isCoolingDown(sessionId)) {
        this.deferLiveCheckpoint(sessionId)
        return 'deferred'
      }
      const checkpoint = await this.takeSnapshotAndCheckpoint(sessionId, {
        teardown: false,
        forceLiveSnapshot: true
      })
      if (isOwed(checkpoint.checkpoint)) {
        this.parts.needs.full.add(sessionId)
        return 'deferred'
      }
      return 'done'
    }
    if (take.records.length === 0 && !this.parts.historyManager?.hasFailedWrite(sessionId)) {
      return 'done'
    }
    if (!this.parts.historyManager) {
      return 'done'
    }
    const appendResult = await this.parts.historyManager.appendIncrements(
      sessionId,
      take.seq,
      take.records
    )
    if (appendResult === 'needs-checkpoint') {
      // The emulator already contains these records; a full snapshot can replace the failed append.
      if (this.parts.needs.isCoolingDown(sessionId)) {
        this.deferLiveCheckpoint(sessionId)
        return 'deferred'
      }
      const checkpoint = await this.takeSnapshotAndCheckpoint(sessionId, {
        teardown: false,
        forceLiveSnapshot: true
      })
      if (isOwed(checkpoint.checkpoint)) {
        this.parts.needs.full.add(sessionId)
        return 'deferred'
      }
      return 'done'
    }
    if (appendResult === 'not-written') {
      return 'deferred'
    }
    if (!this.parts.sessions.wslDistros.has(sessionId)) {
      const probedCwd = await readDaemonLiveSleepCwd(this.parts.client, sessionId)
      if (probedCwd) {
        await this.parts.historyManager.recordProbedCwd(sessionId, probedCwd)
      }
    }
    if (
      appendResult === 'checkpoint-due' &&
      this.parts.client.protocolVersion >= DRAINED_RECORDS_PROTOCOL_VERSION &&
      !this.parts.needs.isCoolingDown(sessionId)
    ) {
      // Compact before the cap refuses a batch, while the log can still rebuild rows evicted from live.
      return await this.compactHistoryLog(sessionId)
    }
    return 'done'
  }

  private async compactHistoryLog(sessionId: string): Promise<'done' | 'deferred'> {
    try {
      const checkpoint = await this.takeSnapshotAndCheckpoint(sessionId, {
        teardown: false,
        requireContinuityProof: true,
        keepLogUnlessDurable: true
      })
      return isOwed(checkpoint.checkpoint) ? 'deferred' : 'done'
    } catch (error) {
      // The daemon may have drained records this reply lost; appending past that gap makes the log unreadable.
      if (this.parts.historyManager?.hasWriter(sessionId)) {
        this.parts.needs.full.add(sessionId)
        this.parts.needs.continuity.add(sessionId)
      }
      throw error
    }
  }

  // The log still holds rows the live window lost, so extend it instead of replacing it.
  private async keepHistoryLog(
    sessionId: string,
    take: TakePendingOutputResult & { snapshot: TerminalSnapshot }
  ): Promise<SnapshotCheckpointResult> {
    const drained = take.drainedRecords ?? []
    // A snapshot take always uses a sequence number; a gap would fail every later continuity proof.
    const records = drained.length > 0 ? drained : [{ kind: 'output' as const, data: '' }]
    const appended = await this.parts.historyManager?.appendIncrements(sessionId, take.seq, records)
    let checkpoint: HistoryCheckpointResult = appended === 'not-written' ? appended : 'unavailable'
    if (appended === 'needs-checkpoint' && this.parts.historyManager) {
      // The full log refused the drained records, so only the live snapshot can put them on disk.
      checkpoint = await this.parts.historyManager.checkpoint(sessionId, take.snapshot, {
        pendingOutputSeq: take.seq
      })
    }
    if (checkpoint === 'retryable' || (checkpoint === 'not-written' && appended !== checkpoint)) {
      this.deferLiveCheckpoint(sessionId)
    } else if (this.parts.historyManager?.hasWriter(sessionId)) {
      this.parts.needs.lastFullAt.set(sessionId, Date.now())
    }
    return { checkpoint, snapshot: take.snapshot }
  }

  private saveLater(sessionId: string, snapshot: TerminalSnapshot): SnapshotCheckpointResult {
    this.parts.needs.lastFullAt.set(sessionId, Date.now())
    this.parts.markSessionDirty(sessionId)
    return { checkpoint: 'not-written', snapshot }
  }

  // Drained records are now on neither disk nor the log, so only the live snapshot holds them.
  private deferLiveCheckpoint(sessionId: string): void {
    this.parts.needs.full.add(sessionId)
    this.parts.needs.live.add(sessionId)
  }

  async takeSnapshotAndCheckpoint(
    sessionId: string,
    opts: {
      teardown: boolean
      forceLiveSnapshot?: boolean
      requireContinuityProof?: boolean
      keepLogUnlessDurable?: boolean
    }
  ): Promise<SnapshotCheckpointResult> {
    const take = await this.parts.client.request<TakePendingOutputResult | null>(
      'takePendingOutput',
      {
        sessionId,
        includeSnapshot: true,
        teardownSnapshot: opts.teardown
      }
    )
    if (take?.snapshot && this.parts.historyManager) {
      // Missing drainedRecords on older daemons cannot mean empty: snapshotting still drained their queue.
      // Teardown records repeat held bytes already emitted; use drainedRecords to avoid replaying them twice.
      const drainedRecords =
        opts.forceLiveSnapshot === true || take.overflowed ? undefined : take.drainedRecords
      let durable: TerminalSnapshot | null
      try {
        durable = this.parts.historyManager.keepsDamagedFiles(sessionId)
          ? await this.foldDamagedHistory(sessionId, { ...take, snapshot: take.snapshot })
          : drainedRecords === undefined
            ? take.snapshot
            : await this.buildDurableHistorySnapshot(
                sessionId,
                take.snapshot,
                { seq: take.seq, records: drainedRecords },
                opts.requireContinuityProof === true
              )
      } catch (error) {
        // Replacing files that can't be read right now would lose the rows only they hold.
        const batch = { seq: take.seq, records: drainedRecords ?? [] }
        if (this.parts.historyManager.keepForNextSave(sessionId, error, batch)) {
          return this.saveLater(sessionId, take.snapshot)
        }
        durable = take.snapshot
      }
      if (!durable) {
        // The old files hold more than this save would.
        this.parts.historyManager.suspendSession(sessionId)
        this.parts.needs.forget(sessionId)
        return { checkpoint: 'unavailable', snapshot: take.snapshot }
      }
      // Every failed rebuild returns the live snapshot itself.
      if (opts.keepLogUnlessDurable && !take.overflowed && durable === take.snapshot) {
        return await this.keepHistoryLog(sessionId, { ...take, snapshot: take.snapshot })
      }
      const probedCwd =
        this.probedShellCwds.get(sessionId) ??
        (!durable.cwd && !this.parts.sessions.wslDistros.has(sessionId)
          ? await readDaemonLiveSleepCwd(this.parts.client, sessionId)
          : null)
      const snapshot = probedCwd ? { ...durable, cwd: probedCwd } : durable
      const checkpoint = await this.parts.historyManager.checkpoint(sessionId, snapshot, {
        pendingOutputSeq: take.seq,
        drainedRecords
      })
      if (checkpoint === 'not-written') {
        if (drainedRecords === undefined) {
          this.deferLiveCheckpoint(sessionId)
        }
        return this.saveLater(sessionId, take.snapshot)
      }
      if (checkpoint === 'retryable') {
        if (opts.keepLogUnlessDurable && !take.overflowed) {
          return await this.keepHistoryLog(sessionId, { ...take, snapshot: take.snapshot })
        }
        this.parts.needs.full.add(sessionId)
        this.parts.needs.live.add(sessionId)
        this.parts.needs.continuity.delete(sessionId)
        this.parts.markSessionDirty(sessionId)
        return { checkpoint, snapshot: take.snapshot }
      }
      if (checkpoint === 'unavailable') {
        this.parts.needs.full.delete(sessionId)
        this.parts.needs.live.delete(sessionId)
        this.parts.needs.continuity.delete(sessionId)
        return { checkpoint, snapshot: take.snapshot }
      }
      this.parts.needs.lastFullAt.set(sessionId, Date.now())
      this.parts.needs.sleptScreens.delete(sessionId)
      this.parts.needs.live.delete(sessionId)
      this.parts.needs.continuity.delete(sessionId)
      return { checkpoint: 'committed', snapshot }
    }
    this.parts.needs.full.delete(sessionId)
    this.parts.needs.live.delete(sessionId)
    this.parts.needs.continuity.delete(sessionId)
    return { checkpoint: 'unavailable', snapshot: take?.snapshot ?? null }
  }

  private owesDamagedSave(sessionId: string): boolean {
    const history = this.parts.historyManager
    return history?.keepsDamagedFiles(sessionId) === true && !history.isSessionDisabled(sessionId)
  }

  private async foldDamagedHistory(
    sessionId: string,
    take: TakePendingOutputResult & { snapshot: TerminalSnapshot }
  ): Promise<TerminalSnapshot | null> {
    const slept = this.parts.needs.sleptScreens.get(sessionId)
    const folded = slept
      ? await foldOnSleptScreen(
          slept,
          take,
          sessionId,
          this.parts.historyManager?.hostingResizeModel()
        )
      : null
    if (folded) {
      this.parts.needs.sleptScreens.set(sessionId, sleptScreenAfter(folded, take.seq))
    }
    return folded
  }

  private async buildDurableHistorySnapshot(
    sessionId: string,
    liveSnapshot: NonNullable<TakePendingOutputResult['snapshot']>,
    drained: KeptOutputBatch,
    requireContinuityProof: boolean
  ): Promise<NonNullable<TakePendingOutputResult['snapshot']>> {
    const kept = await this.parts.historyManager?.outputMissingFromFiles(sessionId)
    if (!this.parts.historyReader || !kept) {
      return liveSnapshot
    }
    const firstSeq = kept[0]?.seq ?? drained.seq
    const isFirstTake = firstSeq === 1
    const proveContinuity =
      requireContinuityProof && !(isFirstTake && this.parts.needs.seeded.has(sessionId))
    try {
      const fold = {
        historyReader: this.parts.historyReader,
        sessionId,
        liveSnapshot,
        pendingRecords: [...kept, drained].flatMap((batch) => batch.records),
        isFirstTake,
        requiredPreviousPendingOutputSeq: proveContinuity ? firstSeq - 1 : undefined,
        wslDistro: this.parts.sessions.wslDistros.get(sessionId),
        resizeModel: this.parts.historyManager?.hostingResizeModel()
      }
      return this.parts.historyManager?.hasFailedWrite(sessionId)
        ? await foldDurableHistorySnapshot(fold)
        : await retryWindowsFileOperationAsync(() => foldDurableHistorySnapshot(fold))
    } catch (error) {
      if (error instanceof TerminalHistoryLockedError) {
        throw error
      }
      console.warn('[history] durable history rebuild failed:', sessionId, error)
      return liveSnapshot
    }
  }
}
