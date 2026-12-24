import { foldDurableHistorySnapshot } from './daemon-durable-history-snapshot'
import { DaemonPtyCheckpointScheduler } from './daemon-pty-checkpoint-scheduler'
import { readDaemonLiveSleepCwd } from '../adapter/daemon-live-sleep-cwd'
import type { SnapshotCheckpointResult } from '../adapter/daemon-pty-runtime-state'
import type { HistoryCheckpointResult } from '../../history/storage/terminal-history-manager-options'
import type { TerminalSnapshot } from '../../protocol/terminal-snapshot'
import type { GetSnapshotResult, TakePendingOutputResult } from '../../protocol/daemon-rpc-contract'

// First version whose every build reports drainedRecords; without them a rotation keeps only live rows.
const DRAINED_RECORDS_PROTOCOL_VERSION = 34

export abstract class DaemonPtyCheckpointPersistence extends DaemonPtyCheckpointScheduler {
  // Defer without appending so cooldown preserves a consistent log prefix; keep the session dirty for retry.
  protected async writeSessionCheckpoint(
    sessionId: string,
    opts: { final: boolean; teardown: boolean }
  ): Promise<'done' | 'deferred'> {
    if (!this.supportsIncrementalCheckpoints) {
      const result = await this.client.request<GetSnapshotResult>('getSnapshot', { sessionId })
      if (result.snapshot && this.historyManager) {
        const checkpoint = await this.historyManager.checkpoint(sessionId, result.snapshot)
        return checkpoint === 'retryable' ? 'deferred' : 'done'
      }
      return 'done'
    }
    if (opts.final || this.sessionsNeedingFullCheckpoint.has(sessionId)) {
      if (!opts.final && this.isFullCheckpointCoolingDown(sessionId)) {
        return 'deferred'
      }
      // Drain and snapshot atomically so warm reattach cannot append records already in the checkpoint.
      const checkpoint = await this.takeSnapshotAndCheckpoint(sessionId, {
        teardown: opts.teardown,
        forceLiveSnapshot: this.sessionsNeedingLiveCheckpoint.has(sessionId),
        requireContinuityProof: this.sessionsNeedingContinuityCheckpoint.has(sessionId)
      })
      if (checkpoint.checkpoint === 'retryable') {
        this.sessionsNeedingFullCheckpoint.add(sessionId)
        return 'deferred'
      }
      this.sessionsNeedingFullCheckpoint.delete(sessionId)
      this.sessionsNeedingLiveCheckpoint.delete(sessionId)
      this.sessionsNeedingContinuityCheckpoint.delete(sessionId)
      return 'done'
    }
    const take = await this.client.request<TakePendingOutputResult | null>('takePendingOutput', {
      sessionId
    })
    if (!take) {
      return 'done'
    }
    if (take.overflowed) {
      // Dropped records leave a log gap; re-anchor with a full snapshot.
      if (this.isFullCheckpointCoolingDown(sessionId)) {
        this.deferLiveCheckpoint(sessionId)
        return 'deferred'
      }
      const checkpoint = await this.takeSnapshotAndCheckpoint(sessionId, {
        teardown: false,
        forceLiveSnapshot: true
      })
      if (checkpoint.checkpoint === 'retryable') {
        this.sessionsNeedingFullCheckpoint.add(sessionId)
        return 'deferred'
      }
      return 'done'
    }
    if (take.records.length === 0) {
      return 'done'
    }
    if (!this.historyManager) {
      return 'done'
    }
    const appendResult = await this.historyManager.appendIncrements(
      sessionId,
      take.seq,
      take.records
    )
    if (appendResult === 'needs-checkpoint') {
      // The emulator already contains these records; a full snapshot can replace the failed append.
      if (this.isFullCheckpointCoolingDown(sessionId)) {
        this.deferLiveCheckpoint(sessionId)
        return 'deferred'
      }
      const checkpoint = await this.takeSnapshotAndCheckpoint(sessionId, {
        teardown: false,
        forceLiveSnapshot: true
      })
      if (checkpoint.checkpoint === 'retryable') {
        this.sessionsNeedingFullCheckpoint.add(sessionId)
        return 'deferred'
      }
      return 'done'
    }
    if (!this.wslDistrosBySessionId.has(sessionId)) {
      const probedCwd = await readDaemonLiveSleepCwd(this.client, sessionId)
      if (probedCwd) {
        await this.historyManager.recordProbedCwd(sessionId, probedCwd)
      }
    }
    if (
      appendResult === 'checkpoint-due' &&
      this.protocolVersion >= DRAINED_RECORDS_PROTOCOL_VERSION &&
      !this.isFullCheckpointCoolingDown(sessionId)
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
      return checkpoint.checkpoint === 'retryable' ? 'deferred' : 'done'
    } catch (error) {
      // The daemon may have drained records this reply lost; appending past that gap makes the log unreadable.
      if (this.historyManager?.hasWriter(sessionId)) {
        this.sessionsNeedingFullCheckpoint.add(sessionId)
        this.sessionsNeedingContinuityCheckpoint.add(sessionId)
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
    const appended = await this.historyManager?.appendIncrements(sessionId, take.seq, records)
    let checkpoint: HistoryCheckpointResult = 'unavailable'
    if (appended === 'needs-checkpoint' && this.historyManager) {
      // The full log refused the drained records, so only the live snapshot can put them on disk.
      checkpoint = await this.historyManager.checkpoint(sessionId, take.snapshot, {
        pendingOutputSeq: take.seq
      })
    }
    if (checkpoint === 'retryable') {
      this.deferLiveCheckpoint(sessionId)
    } else if (this.historyManager?.hasWriter(sessionId)) {
      this.lastFullCheckpointAt.set(sessionId, Date.now())
    }
    return { checkpoint, snapshot: take.snapshot }
  }

  // Drained records are now on neither disk nor the log, so only the live snapshot holds them.
  private deferLiveCheckpoint(sessionId: string): void {
    this.sessionsNeedingFullCheckpoint.add(sessionId)
    this.sessionsNeedingLiveCheckpoint.add(sessionId)
  }

  protected async takeSnapshotAndCheckpoint(
    sessionId: string,
    opts: {
      teardown: boolean
      forceLiveSnapshot?: boolean
      requireContinuityProof?: boolean
      keepLogUnlessDurable?: boolean
    }
  ): Promise<SnapshotCheckpointResult> {
    const take = await this.client.request<TakePendingOutputResult | null>('takePendingOutput', {
      sessionId,
      includeSnapshot: true,
      teardownSnapshot: opts.teardown
    })
    if (take?.snapshot && this.historyManager) {
      // Missing drainedRecords on older daemons cannot mean empty: snapshotting still drained their queue.
      // Teardown records repeat held bytes already emitted; use drainedRecords to avoid replaying them twice.
      const durable =
        take.drainedRecords === undefined || opts.forceLiveSnapshot === true || take.overflowed
          ? take.snapshot
          : await this.buildDurableHistorySnapshot(sessionId, take.snapshot, take.drainedRecords, {
              isFirstTake: take.seq === 1,
              ...(opts.requireContinuityProof === true
                ? { requiredPreviousPendingOutputSeq: take.seq - 1 }
                : {})
            })
      // Every failed rebuild returns the live snapshot itself.
      if (opts.keepLogUnlessDurable && !take.overflowed && durable === take.snapshot) {
        return await this.keepHistoryLog(sessionId, { ...take, snapshot: take.snapshot })
      }
      const probedCwd =
        this.probedShellCwds.get(sessionId) ??
        (!durable.cwd && !this.wslDistrosBySessionId.has(sessionId)
          ? await readDaemonLiveSleepCwd(this.client, sessionId)
          : null)
      const snapshot = probedCwd ? { ...durable, cwd: probedCwd } : durable
      const checkpoint = await this.historyManager.checkpoint(sessionId, snapshot, {
        pendingOutputSeq: take.seq
      })
      if (checkpoint === 'retryable') {
        if (opts.keepLogUnlessDurable && !take.overflowed) {
          return await this.keepHistoryLog(sessionId, { ...take, snapshot: take.snapshot })
        }
        this.sessionsNeedingFullCheckpoint.add(sessionId)
        this.sessionsNeedingLiveCheckpoint.add(sessionId)
        this.sessionsNeedingContinuityCheckpoint.delete(sessionId)
        this.markSessionDirty(sessionId)
        return { checkpoint, snapshot: take.snapshot }
      }
      if (checkpoint === 'unavailable') {
        this.sessionsNeedingFullCheckpoint.delete(sessionId)
        this.sessionsNeedingLiveCheckpoint.delete(sessionId)
        this.sessionsNeedingContinuityCheckpoint.delete(sessionId)
        return { checkpoint, snapshot: take.snapshot }
      }
      this.lastFullCheckpointAt.set(sessionId, Date.now())
      this.sessionsNeedingLiveCheckpoint.delete(sessionId)
      this.sessionsNeedingContinuityCheckpoint.delete(sessionId)
      return { checkpoint: 'committed', snapshot }
    }
    this.sessionsNeedingFullCheckpoint.delete(sessionId)
    this.sessionsNeedingLiveCheckpoint.delete(sessionId)
    this.sessionsNeedingContinuityCheckpoint.delete(sessionId)
    return { checkpoint: 'unavailable', snapshot: take?.snapshot ?? null }
  }

  protected async buildDurableHistorySnapshot(
    sessionId: string,
    liveSnapshot: NonNullable<TakePendingOutputResult['snapshot']>,
    pendingRecords: TakePendingOutputResult['records'],
    opts: {
      isFirstTake: boolean
      requiredPreviousPendingOutputSeq?: number
    }
  ): Promise<NonNullable<TakePendingOutputResult['snapshot']>> {
    if (!this.historyReader) {
      return liveSnapshot
    }
    try {
      return await foldDurableHistorySnapshot({
        historyReader: this.historyReader,
        sessionId,
        liveSnapshot,
        pendingRecords,
        isFirstTake: opts.isFirstTake,
        requiredPreviousPendingOutputSeq: opts.requiredPreviousPendingOutputSeq,
        wslDistro: this.wslDistrosBySessionId.get(sessionId),
        viewerScrollbackRows: this.viewerScrollbackRowsBySessionId.get(sessionId),
        resizeModel: this.historyManager?.hostingResizeModel()
      })
    } catch (error) {
      console.warn('[history] durable history rebuild failed:', sessionId, error)
      return liveSnapshot
    }
  }
}
