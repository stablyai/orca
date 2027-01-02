import { setTimeout as delay } from 'node:timers/promises'
import { awaitDaemonWorkWithinCallerDeadline } from '../../launch/daemon-request-deadline'
import type { DaemonPtySessions } from '../adapter/daemon-pty-sessions'
import {
  DaemonConnectionLostError,
  isReplyTooLargeError,
  SessionNotFoundError
} from '../../protocol/daemon-errors'
import { GET_SNAPSHOT_PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import type { DaemonClient } from '../../transport/client/daemon-client'
import type { DaemonPtyCheckpointPersistence } from './daemon-pty-checkpoint-persistence'
import type { CheckpointSessionQueue } from './daemon-checkpoint-session-queue'
import { type CheckpointAdmission, MAX_CONCURRENT_CHECKPOINTS } from './daemon-checkpoint-admission'
import type { HistoryManager } from '../../history/storage/history-manager'
import type { CheckpointNeeds } from './daemon-checkpoint-needs'
import type { DeepSaveSlot } from './daemon-deep-save-slot'

const CHECKPOINT_INTERVAL_MS = 5_000
const PERIODIC_CHECKPOINT_DEADLINE_MS = 15_000
const QUIT_RETRY_DELAY_MS = 750
// One budget for all tabs: an update quit has 4 s in total.
const QUIT_RETRY_BUDGET_MS = 1_000
// The newest rows of every tab matter more than the older rows of some.
const QUIT_JOIN_BUDGET_MS = 2_000

type CheckpointSchedulerParts = {
  client: Pick<DaemonClient, 'protocolVersion'>
  historyManager: Pick<HistoryManager, 'hasUnsavedOutput'> | null
  sessions: Pick<DaemonPtySessions, 'active'>
  needs: CheckpointNeeds
  admission: CheckpointAdmission
  queue: CheckpointSessionQueue
  deepSaves: DeepSaveSlot
  checkpoints: Pick<DaemonPtyCheckpointPersistence, 'isDeepAndComplete' | 'writeSessionCheckpoint'>
}

/** Decides when sessions are checkpointed, and keeps checkpoint passes from overlapping. */
export class DaemonPtyCheckpointScheduler {
  private checkpointTimer: ReturnType<typeof setTimeout> | null = null
  private checkpointInFlight: Promise<void> | null = null

  constructor(private readonly parts: CheckpointSchedulerParts) {}

  /** Drops what an ended session still owed. */
  forget(sessionId: string): void {
    this.parts.needs.forget(sessionId)
    this.parts.admission.forgetWarnings(sessionId)
    this.stopCheckpointTimerIfIdle()
  }

  /** Drops everything every session still owed. */
  reset(): void {
    this.stopCheckpointTimer()
    this.parts.needs.clearDirty()
    this.parts.needs.clearOwed()
    this.parts.admission.clearWarnings()
  }

  private stopCheckpointTimer(): void {
    if (!this.checkpointTimer) {
      return
    }
    clearTimeout(this.checkpointTimer)
    this.checkpointTimer = null
  }

  private stopCheckpointTimerIfIdle(): void {
    if (this.parts.needs.dirty.size === 0) {
      this.stopCheckpointTimer()
    }
  }

  scheduleCheckpointTimer(): void {
    if (
      this.checkpointTimer ||
      !this.parts.historyManager ||
      this.parts.client.protocolVersion < GET_SNAPSHOT_PROTOCOL_VERSION ||
      this.parts.needs.dirty.size === 0
    ) {
      return
    }
    // Dirty-gate timers so idle terminals do not wake the main process.
    this.checkpointTimer = setTimeout(() => {
      this.checkpointTimer = null
      // Serialize checkpoint passes: concurrent temporary-file renames can disable history writes.
      if (this.checkpointInFlight) {
        this.scheduleCheckpointTimer()
        return
      }
      const checkpoint = this.checkpointDirtySessions()
      this.checkpointInFlight = checkpoint
      void checkpoint
        .finally(() => {
          if (this.checkpointInFlight === checkpoint) {
            this.checkpointInFlight = null
            this.scheduleCheckpointTimer()
          }
        })
        // finally preserves rejection; handle it on this unawaited timer task.
        .catch(() => {})
    }, CHECKPOINT_INTERVAL_MS)
  }

  markSessionDirty(sessionId: string): void {
    if (!this.parts.sessions.active.has(sessionId)) {
      return
    }
    this.parts.needs.dirty.set(sessionId, (this.parts.needs.dirty.get(sessionId) ?? 0) + 1)
    this.scheduleCheckpointTimer()
  }

  private async checkpointDirtySessions(): Promise<void> {
    if (!this.parts.historyManager || this.parts.needs.dirty.size === 0) {
      return
    }
    // Track versions so idle sessions stay cheap and writes arriving mid-checkpoint remain dirty.
    const versions = new Map(
      [...this.parts.needs.dirty].filter(([sessionId]) => this.parts.sessions.active.has(sessionId))
    )
    if (versions.size === 0) {
      this.parts.needs.dirty.clear()
      this.stopCheckpointTimer()
      return
    }
    const completed = await this.checkpointSessions(versions.keys())
    for (const [sessionId, version] of versions) {
      if (completed.has(sessionId) && this.parts.needs.dirty.get(sessionId) === version) {
        this.parts.needs.dirty.delete(sessionId)
      }
    }
    this.stopCheckpointTimerIfIdle()
  }

  /** False only when `callerDeadlineMs` expired first; the checkpoint itself keeps running. */
  async runExclusiveCheckpoint(
    operation: () => Promise<void>,
    options: { rescheduleDirty?: boolean; callerDeadlineMs?: number } = {}
  ): Promise<boolean> {
    this.stopCheckpointTimer()
    // Chain every waiter; awaiting only the active operation would release siblings together.
    const previous = this.checkpointInFlight ?? Promise.resolve()
    const checkpoint = previous.catch(() => {}).then(operation)
    this.checkpointInFlight = checkpoint
    // Release on checkpoint settlement, not caller timeout, so durable writes finish and later waiters stay ordered.
    const settled = checkpoint.then(
      () => this.releaseExclusiveCheckpoint(checkpoint, options.rescheduleDirty),
      (err: unknown) => {
        this.releaseExclusiveCheckpoint(checkpoint, options.rescheduleDirty)
        throw err
      }
    )
    if (options.callerDeadlineMs === undefined) {
      await settled
      return true
    }
    return await awaitDaemonWorkWithinCallerDeadline(settled, options.callerDeadlineMs)
  }

  private releaseExclusiveCheckpoint(
    checkpoint: Promise<void>,
    rescheduleDirty: boolean | undefined
  ): void {
    if (this.checkpointInFlight === checkpoint) {
      this.checkpointInFlight = null
    }
    this.stopCheckpointTimer()
    if (rescheduleDirty !== false) {
      this.scheduleCheckpointTimer()
    }
  }

  // Final disconnect snapshots preserve scanner state because daemon PTYs remain alive for reattach.
  async checkpointAllSessions(): Promise<void> {
    // Deep rebuilds go one by one, so they come last.
    const rebuildsDeep = (sessionId: string): boolean =>
      this.parts.deepSaves.isDeep(sessionId) && !this.parts.checkpoints.isDeepAndComplete(sessionId)
    const joinsUntil = Date.now() + QUIT_JOIN_BUDGET_MS
    const active = [...this.parts.sessions.active]
    const completed = await this.checkpointSessions(
      [...active.filter((id) => !rebuildsDeep(id)), ...active.filter(rebuildsDeep)],
      { final: true, joinsUntil }
    )
    const refused = [...this.parts.sessions.active].filter((sessionId) =>
      this.parts.historyManager?.hasUnsavedOutput(sessionId)
    )
    if (refused.length > 0) {
      await delay(QUIT_RETRY_DELAY_MS)
      const startUntil = Date.now() + QUIT_RETRY_BUDGET_MS
      const saved = await this.checkpointSessions(refused, { final: true, startUntil, joinsUntil })
      saved.forEach((sessionId) => completed.add(sessionId))
    }
    for (const sessionId of completed) {
      this.parts.needs.dirty.delete(sessionId)
    }
  }

  /** Sleep's last save. False when it failed but a later one can still work. */
  async saveBeforeSleep(sessionId: string): Promise<boolean> {
    if (
      !this.parts.historyManager ||
      this.parts.client.protocolVersion < GET_SNAPSHOT_PROTOCOL_VERSION
    ) {
      return true
    }
    try {
      return (await this.checkpointSession(sessionId, { final: true, teardown: true })) === 'done'
    } catch (error) {
      if (error instanceof DaemonConnectionLostError || error instanceof SessionNotFoundError) {
        throw error
      }
      console.warn('[history] checkpoint failed:', sessionId, error)
      // An older daemon would refuse this screen every time, and the terminal could never sleep.
      return isReplyTooLargeError(error)
    }
  }

  private async checkpointSessions(
    sessionIds: Iterable<string>,
    opts?: { final?: boolean; startUntil?: number; joinsUntil?: number }
  ): Promise<Set<string>> {
    const completed = new Set<string>()
    if (!this.parts.historyManager) {
      return completed
    }
    const ids = Array.from(sessionIds)
    let nextIndex = 0

    const checkpointNext = async (): Promise<void> => {
      for (;;) {
        // No worker in this pass awaits abandoned work, so a full admission set cannot open here.
        if (opts?.final !== true && this.parts.admission.isFull) {
          const deferredSessionId = ids[nextIndex]
          if (deferredSessionId !== undefined) {
            this.parts.admission.reportGlobalDenial(deferredSessionId)
          }
          return
        }
        const index = nextIndex
        nextIndex++
        if (index >= ids.length || (opts?.startUntil && Date.now() > opts.startUntil)) {
          return
        }
        const sessionId = ids[index]
        await this.checkpointSession(sessionId, {
          final: opts?.final === true,
          teardown: false,
          joinsUntil: opts?.joinsUntil
        })
          .then((result) => {
            // Deferred sessions stay dirty for later checkpoint retries.
            if (result === 'done') {
              completed.add(sessionId)
            }
          })
          .catch((err) => console.warn('[history] checkpoint failed:', sessionId, err))
      }
    }
    // Limit simultaneous CPU and disk work across dirty terminals.
    const workers = Array.from(
      {
        length: Math.min(MAX_CONCURRENT_CHECKPOINTS, ids.length)
      },
      () => checkpointNext()
    )
    await Promise.all(workers)
    return completed
  }

  private async checkpointSession(
    sessionId: string,
    opts: { final: boolean; teardown: boolean; joinsUntil?: number }
  ): Promise<'done' | 'deferred'> {
    // Final writes must persist the last screen; wait for queued compaction instead of deferring.
    if (opts.final) {
      return await this.parts.queue.run(sessionId, () =>
        this.parts.checkpoints.writeSessionCheckpoint(sessionId, opts)
      )
    }
    // Deferral preserves dirty state and lets admitted writes commit before the next retry.
    if (this.parts.queue.isSaturated(sessionId) || !this.parts.admission.tryAdmit(sessionId)) {
      return 'deferred'
    }
    const run = async (): Promise<'done' | 'deferred'> => {
      try {
        return await this.parts.checkpoints.writeSessionCheckpoint(sessionId, opts)
      } finally {
        this.parts.admission.release(sessionId)
        this.parts.admission.periodicDeadlineWarned.delete(sessionId)
      }
    }
    return await this.parts.queue.runWithDeadline(
      sessionId,
      run,
      PERIODIC_CHECKPOINT_DEADLINE_MS,
      'deferred',
      {
        onDeadline: () => {
          if (!this.parts.admission.periodicDeadlineWarned.has(sessionId)) {
            this.parts.admission.periodicDeadlineWarned.add(sessionId)
            console.warn('[history] periodic checkpoint deadline exceeded:', sessionId)
          }
        },
        onAbandonedRejection: (error) => {
          console.warn('[history] checkpoint failed:', sessionId, error)
        }
      }
    )
  }
}
