import { buildDurableCheckpointSnapshot } from './daemon-durable-history-snapshot'
import { DaemonPtyCheckpointScheduler } from './daemon-pty-checkpoint-scheduler'
import { readDaemonLiveSleepCwd } from '../adapter/daemon-live-sleep-cwd'
import type {
  SessionCheckpointOutcome,
  SnapshotCheckpointResult
} from '../adapter/daemon-pty-runtime-state'
import type { GetSnapshotResult, TakePendingOutputResult } from '../../protocol/daemon-rpc-contract'

function settledCheckpointOutcome(result: SnapshotCheckpointResult): SessionCheckpointOutcome {
  if (result.checkpoint === 'committed') {
    return 'done'
  }
  if (result.checkpoint === 'retryable') {
    return 'deferred'
  }
  return result.checkpoint
}

export abstract class DaemonPtyCheckpointPersistence extends DaemonPtyCheckpointScheduler {
  // Defer without appending so cooldown preserves a consistent log prefix; keep the session dirty for retry.
  protected async writeSessionCheckpoint(
    sessionId: string,
    opts: { final: boolean; teardown: boolean }
  ): Promise<SessionCheckpointOutcome> {
    if (!this.supportsIncrementalCheckpoints) {
      const result = await this.client.request<GetSnapshotResult>('getSnapshot', { sessionId })
      if (result.snapshot && this.historyManager) {
        const checkpoint = await this.historyManager.checkpoint(sessionId, result.snapshot)
        if (checkpoint === 'committed') {
          return 'done'
        }
        return checkpoint === 'retryable' ? 'deferred' : 'unavailable'
      }
      return this.historyManager ? 'uncaptured' : 'unavailable'
    }
    if (
      opts.final ||
      this.sessionsNeedingFullCheckpoint.has(sessionId) ||
      this.sessionsNeedingLiveCheckpoint.has(sessionId)
    ) {
      if (!opts.final && this.isFullCheckpointCoolingDown(sessionId)) {
        return 'deferred'
      }
      if (this.sessionsNeedingLiveCheckpoint.has(sessionId)) {
        this.lastFullCheckpointAt.set(sessionId, Date.now())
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
      // 'committed' is the only outcome that does not settle its own markers in the take.
      this.sessionsNeedingFullCheckpoint.delete(sessionId)
      return this.sessionsNeedingLiveCheckpoint.has(sessionId)
        ? 'deferred'
        : settledCheckpointOutcome(checkpoint)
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
        this.sessionsNeedingFullCheckpoint.add(sessionId)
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
      return settledCheckpointOutcome(checkpoint)
    }
    if (take.records.length === 0) {
      return 'done'
    }
    if (!this.historyManager) {
      return 'unavailable'
    }
    const appendResult = await this.historyManager.appendIncrements(
      sessionId,
      take.seq,
      take.records
    )
    if (appendResult === 'needs-checkpoint') {
      // The emulator already contains these records; a full snapshot can replace the failed append.
      if (this.isFullCheckpointCoolingDown(sessionId)) {
        this.sessionsNeedingFullCheckpoint.add(sessionId)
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
      return settledCheckpointOutcome(checkpoint)
    }
    if (!this.wslDistrosBySessionId.has(sessionId)) {
      const probedCwd = await readDaemonLiveSleepCwd(this.client, sessionId)
      if (probedCwd) {
        await this.historyManager.recordProbedCwd(sessionId, probedCwd)
      }
    }
    return 'done'
  }

  protected async takeSnapshotAndCheckpoint(
    sessionId: string,
    opts: {
      teardown: boolean
      forceLiveSnapshot?: boolean
      requireContinuityProof?: boolean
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
        this.sessionsNeedingFullCheckpoint.add(sessionId)
        this.sessionsNeedingLiveCheckpoint.add(sessionId)
        this.sessionsNeedingContinuityCheckpoint.delete(sessionId)
        this.markSessionDirty(sessionId)
        return { checkpoint, snapshot: take.snapshot }
      }
      if (checkpoint === 'unavailable') {
        this.sessionsNeedingFullCheckpoint.delete(sessionId)
        this.sessionsNeedingContinuityCheckpoint.delete(sessionId)
        return { checkpoint, snapshot: take.snapshot }
      }
      this.lastFullCheckpointAt.set(sessionId, Date.now())
      this.sessionsNeedingLiveCheckpoint.delete(sessionId)
      this.sessionsNeedingContinuityCheckpoint.delete(sessionId)
      return { checkpoint: 'committed', snapshot }
    }
    this.sessionsNeedingFullCheckpoint.delete(sessionId)
    this.sessionsNeedingContinuityCheckpoint.delete(sessionId)
    return this.historyManager
      ? { checkpoint: 'uncaptured', snapshot: null }
      : { checkpoint: 'unavailable', snapshot: take?.snapshot ?? null }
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
      const restoreInfo = await this.historyReader.detectColdRestore(sessionId, {
        ignoreCleanEnd: true,
        wslDistro: this.wslDistrosBySessionId.get(sessionId)
      })
      if (
        (!restoreInfo && !opts.isFirstTake) ||
        (opts.requiredPreviousPendingOutputSeq !== undefined &&
          restoreInfo?.pendingOutputSeq !== opts.requiredPreviousPendingOutputSeq)
      ) {
        console.warn('[history] durable continuity unproven; using live snapshot:', sessionId)
        return liveSnapshot
      }
      return await buildDurableCheckpointSnapshot({
        liveSnapshot,
        restoreInfo,
        pendingRecords,
        isFirstTake: opts.isFirstTake,
        resizeModel: this.historyManager?.hostingResizeModel()
      })
    } catch (error) {
      console.warn('[history] durable history rebuild failed:', sessionId, error)
      return liveSnapshot
    }
  }
}
