import { retryWindowsFileOperationAsync } from '#shared/file-write/windows-retry-file-operations'
import {
  buildDurableCheckpointSnapshot,
  foldDurableHistorySnapshot
} from './daemon-durable-history-snapshot'
import {
  foldOnSleptScreen,
  joinLiveOnFiles,
  sleptScreenAfter,
  sleptScreenOfFiles,
  sleptScreenOfRefusedSave,
  type SleptScreen
} from './daemon-slept-screen-fold'
import type { CheckpointNeeds } from './daemon-checkpoint-needs'
import type { DeepSaveSlot } from './daemon-deep-save-slot'
import { readDaemonLiveSleepCwd } from '../adapter/daemon-live-sleep-cwd'
import type { DaemonPtySessions } from '../adapter/daemon-pty-sessions'
import type {
  FullSaveOptions,
  SnapshotCheckpointResult
} from '../adapter/daemon-pty-adapter-options'
import {
  TerminalHistoryLockedError,
  type HistoryReader
} from '../../history/restoration/history-reader'
import type { ColdRestoreInfo } from '../../history/restoration/terminal-history-cold-restore-info'
import { historyDepthRows, isDeepHistory } from '../../history/restoration/terminal-history-depth'
import type { HistoryManager } from '../../history/storage/history-manager'
import type { HistoryCheckpointResult } from '../../history/storage/terminal-history-manager-options'
import type { TerminalSnapshot } from '../../protocol/terminal-snapshot'
import type {
  GetSnapshotResult,
  PendingOutputRecord,
  TakePendingOutputResult
} from '../../protocol/daemon-rpc-contract'
import { TAKE_PENDING_OUTPUT_PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import type { DaemonClient } from '../../transport/client/daemon-client'

// First version whose every build reports drainedRecords; without them a rotation keeps only live rows.
const DRAINED_RECORDS_PROTOCOL_VERSION = 34

type CheckpointPersistenceParts = {
  client: Pick<DaemonClient, 'protocolVersion' | 'request'>
  historyManager: HistoryManager | null
  historyReader: HistoryReader | null
  needs: CheckpointNeeds
  deepSaves: DeepSaveSlot
  sessions: Pick<DaemonPtySessions, 'wslDistros'>
  markSessionDirty: (sessionId: string) => void
}

// A snapshot take always uses a sequence number; a gap would fail every later continuity proof.
function recordsOrPlaceholder(drained: PendingOutputRecord[] | undefined): PendingOutputRecord[] {
  return drained?.length ? drained : [{ kind: 'output', data: '' }]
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
    // Rebuilding ten deep terminals can take longer than an update quit may; appending loses nothing.
    const appendsAtQuit = opts.final && !opts.teardown && this.isDeepAndComplete(sessionId)
    if ((opts.final && !appendsAtQuit) || this.owesFullSave(sessionId)) {
      if (!opts.final && this.parts.needs.isCoolingDown(sessionId)) {
        return 'deferred'
      }
      // Drain and snapshot atomically so warm reattach cannot append records already in the checkpoint.
      const checkpoint = await this.takeSnapshotAndCheckpoint(sessionId, {
        teardown: opts.teardown,
        // Quit tries all refused tabs again after one shared pause.
        tryOnce: opts.final && !opts.teardown,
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
    // Taking more first would only move it from the daemon into this app's memory.
    const kept = await this.parts.historyManager?.appendKept(sessionId)
    if (kept === 'not-written') {
      return 'deferred'
    }
    if (kept === 'needs-checkpoint') {
      return await this.replaceFullLog(sessionId, opts.final)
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
      if (
        !opts.final &&
        (this.parts.needs.isCoolingDown(sessionId) || this.parts.deepSaves.isBusyFor(sessionId))
      ) {
        this.deferLiveCheckpoint(sessionId)
        return 'deferred'
      }
      const checkpoint = await this.takeSnapshotAndCheckpoint(sessionId, {
        teardown: false,
        tryOnce: opts.final,
        forceLiveSnapshot: true
      })
      if (isOwed(checkpoint.checkpoint)) {
        this.parts.needs.full.add(sessionId)
        return 'deferred'
      }
      return 'done'
    }
    const quitCwd = this.probedShellCwds.get(sessionId)
    await (quitCwd && this.parts.historyManager?.recordProbedCwd(sessionId, quitCwd))
    if (take.records.length === 0) {
      this.parts.historyManager?.confirmSaved(sessionId)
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
      return await this.replaceFullLog(sessionId, opts.final)
    }
    if (appendResult === 'not-written') {
      return 'deferred'
    }
    this.parts.deepSaves.noteAppended(sessionId, take.records)
    if (!this.parts.sessions.wslDistros.has(sessionId)) {
      const probedCwd = await readDaemonLiveSleepCwd(this.parts.client, sessionId)
      if (probedCwd) {
        await this.parts.historyManager.recordProbedCwd(sessionId, probedCwd)
      }
    }
    if (
      appendResult === 'checkpoint-due' &&
      !opts.final &&
      this.parts.client.protocolVersion >= DRAINED_RECORDS_PROTOCOL_VERSION &&
      !this.parts.needs.isCoolingDown(sessionId)
    ) {
      // Compact before the cap refuses a batch, while the log can still rebuild rows evicted from live.
      return await this.compactHistoryLog(sessionId)
    }
    return 'done'
  }

  /** The log took no more, so the save joins the files, the output it refused and the live screen. */
  private async replaceFullLog(sessionId: string, final: boolean): Promise<'done' | 'deferred'> {
    this.parts.needs.full.add(sessionId)
    if (!final && this.parts.needs.isCoolingDown(sessionId)) {
      return 'deferred'
    }
    const save = { teardown: false, tryOnce: final }
    const { checkpoint } = await this.takeSnapshotAndCheckpoint(sessionId, save)
    if (isOwed(checkpoint)) {
      return 'deferred'
    }
    this.parts.needs.full.delete(sessionId)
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
    const records = recordsOrPlaceholder(take.drainedRecords)
    const appended = await this.parts.historyManager?.appendIncrements(sessionId, take.seq, records)
    let checkpoint: HistoryCheckpointResult = appended === 'not-written' ? appended : 'unavailable'
    if (appended === 'needs-checkpoint' && this.parts.historyManager) {
      // The full log refused the drained records, so only the live snapshot can put them on disk.
      checkpoint = await this.parts.historyManager.checkpoint(sessionId, take.snapshot, {
        pendingOutputSeq: take.seq
      })
    }
    if (checkpoint === 'retryable') {
      this.deferLiveCheckpoint(sessionId)
    } else if (this.parts.historyManager?.hasWriter(sessionId)) {
      this.parts.needs.lastFullAt.set(sessionId, Date.now())
    }
    return { checkpoint, snapshot: take.snapshot }
  }

  // Drained records are now on neither disk nor the log, so only the live snapshot holds them.
  private deferLiveCheckpoint(sessionId: string): void {
    this.parts.needs.full.add(sessionId)
    this.parts.needs.live.add(sessionId)
  }

  /** A periodic save leaves a busy deep slot to others and comes back; Sleep and quit wait for it. */
  async takeSnapshotAndCheckpoint(
    sessionId: string,
    opts: FullSaveOptions
  ): Promise<SnapshotCheckpointResult> {
    if (opts.holdsDeepSlot || !this.parts.deepSaves.isDeep(sessionId)) {
      return await this.saveSnapshot(sessionId, opts)
    }
    const release =
      opts.teardown || opts.tryOnce
        ? await this.parts.deepSaves.take(sessionId, opts.teardown)
        : this.parts.deepSaves.tryTake()
    if (!release) {
      this.parts.markSessionDirty(sessionId)
      return { checkpoint: 'not-written', snapshot: null }
    }
    try {
      return await this.saveSnapshot(sessionId, opts)
    } finally {
      release()
    }
  }

  private async saveSnapshot(
    sessionId: string,
    opts: FullSaveOptions
  ): Promise<SnapshotCheckpointResult> {
    const wasUnsaved = this.parts.historyManager?.hasUnsavedOutput(sessionId) === true
    if (!wasUnsaved) {
      this.dropStaleScreens(sessionId)
    }
    let files: ColdRestoreInfo | null = null
    try {
      files = wasUnsaved ? await this.readFilesForHeldScreen(sessionId) : null
    } catch (error) {
      if (!(error instanceof TerminalHistoryLockedError)) {
        throw error
      }
      this.parts.markSessionDirty(sessionId)
      return { checkpoint: 'not-written', snapshot: null }
    }
    const take = await this.parts.client.request<TakePendingOutputResult | null>(
      'takePendingOutput',
      {
        sessionId,
        includeSnapshot: true,
        teardownSnapshot: opts.teardown,
        overflowTail: true
      }
    )
    if (take?.snapshot && this.parts.historyManager) {
      // Missing drainedRecords on older daemons cannot mean empty: snapshotting still drained their queue.
      // Teardown records repeat held bytes already emitted; use drainedRecords to avoid replaying them twice.
      const live = take.overflowTail
        ? await buildDurableCheckpointSnapshot({
            sessionId,
            liveSnapshot: take.snapshot,
            restoreInfo: { ...take.overflowTail.base, cwd: take.overflowTail.base.cwd ?? '' },
            pendingRecords: take.overflowTail.records,
            isFirstTake: false,
            resizeModel: this.parts.historyManager.hostingResizeModel()
          })
        : take.snapshot
      const held = wasUnsaved
        ? await this.heldScreen(sessionId, files, { seq: take.seq, snapshot: take.snapshot })
        : this.parts.needs.sleptScreens.get(sessionId)
      const missesOutput = opts.forceLiveSnapshot === true || take.overflowed
      // At the default depth the newest output alone nearly fills the files.
      const joinsDeepFiles = missesOutput && isDeepHistory(historyDepthRows())
      let durable: TerminalSnapshot | null
      try {
        durable =
          held || this.parts.historyManager.keepsDamagedFiles(sessionId)
            ? await this.foldHeldScreen(sessionId, held, { ...take, snapshot: live })
            : take.drainedRecords === undefined || missesOutput
              ? joinsDeepFiles
                ? await joinLiveOnFiles(
                    await this.readFilesForHeldScreen(sessionId),
                    { ...take, snapshot: live },
                    sessionId,
                    this.parts.historyManager.hostingResizeModel()
                  )
                : live
              : await this.buildDurableHistorySnapshot(
                  sessionId,
                  take.snapshot,
                  take.drainedRecords,
                  {
                    isFirstTake: take.seq === 1,
                    // Compaction keeps the log instead.
                    joinsOverGap: !opts.keepLogUnlessDurable,
                    retryLocked: opts.teardown,
                    ...(opts.requireContinuityProof === true &&
                    !(take.seq === 1 && this.parts.needs.seeded.has(sessionId))
                      ? { requiredPreviousPendingOutputSeq: take.seq - 1 }
                      : {})
                  }
                )
      } catch (error) {
        if (!(error instanceof TerminalHistoryLockedError)) {
          throw error
        }
        const kept = joinsDeepFiles
          ? null
          : {
              seq: take.seq,
              records: recordsOrPlaceholder(take.drainedRecords),
              followsLog: !this.parts.needs.full.has(sessionId)
            }
        if (joinsDeepFiles) {
          this.parts.needs.refusedScreens.set(sessionId, { snapshot: live, seq: take.seq })
          this.parts.needs.full.add(sessionId)
        }
        this.parts.historyManager.keepOutput(sessionId, kept, error)
        this.parts.markSessionDirty(sessionId)
        return { checkpoint: 'not-written', snapshot: take.snapshot }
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
        tryOnce: opts.tryOnce
      })
      if (checkpoint === 'not-written') {
        if (!held && durable !== live) {
          this.parts.needs.sleptScreens.set(sessionId, sleptScreenAfter(durable, take.seq))
        } else if (!held) {
          this.parts.needs.refusedScreens.set(sessionId, { snapshot: durable, seq: take.seq })
        }
        this.parts.needs.full.add(sessionId)
        // Most locks are gone by the next save; only a disk that keeps refusing gets the usual pause.
        if (wasUnsaved) {
          this.parts.needs.lastFullAt.set(sessionId, Date.now())
        } else {
          this.parts.needs.lastFullAt.delete(sessionId)
        }
        this.parts.markSessionDirty(sessionId)
        return { checkpoint, snapshot: take.snapshot }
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
      this.parts.needs.savedRows.set(sessionId, snapshot.scrollbackLines + snapshot.rows)
      this.parts.needs.dropHeldScreens(sessionId)
      this.parts.needs.live.delete(sessionId)
      this.parts.needs.continuity.delete(sessionId)
      return { checkpoint: 'committed', snapshot }
    }
    this.parts.needs.full.delete(sessionId)
    this.parts.needs.live.delete(sessionId)
    this.parts.needs.continuity.delete(sessionId)
    return { checkpoint: 'unavailable', snapshot: take?.snapshot ?? null }
  }

  private owesFullSave(sessionId: string): boolean {
    return this.parts.needs.full.has(sessionId) || this.owesHeldSave(sessionId)
  }

  /** Whether appending the newest output is all a deep terminal's files need. */
  isDeepAndComplete(sessionId: string): boolean {
    return (
      this.parts.deepSaves.isDeep(sessionId) &&
      !this.owesFullSave(sessionId) &&
      this.parts.historyManager?.hasUnsavedOutput(sessionId) !== true
    )
  }

  private owesHeldSave(sessionId: string): boolean {
    const history = this.parts.historyManager
    if (history?.keepsDamagedFiles(sessionId)) {
      return !history.isSessionDisabled(sessionId)
    }
    this.dropStaleScreens(sessionId)
    return this.parts.needs.sleptScreens.has(sessionId)
  }

  /** A new shell on the same tab starts from the files, not from what an old save held. */
  private dropStaleScreens(sessionId: string): void {
    const history = this.parts.historyManager
    if (!history?.keepsDamagedFiles(sessionId) && !history?.hasUnsavedOutput(sessionId)) {
      this.parts.needs.dropHeldScreens(sessionId)
    }
  }

  private async readFilesForHeldScreen(sessionId: string): Promise<ColdRestoreInfo | null> {
    if (!this.parts.historyReader || this.owesHeldSave(sessionId)) {
      return null
    }
    const kept = this.parts.historyManager?.keptOutput(sessionId)
    return await this.parts.historyReader.detectColdRestore(sessionId, {
      ignoreCleanEnd: true,
      throwIfLocked: true,
      withoutBatchSeq: kept?.followsLog ? kept.seq : undefined,
      wslDistro: this.parts.sessions.wslDistros.get(sessionId)
    })
  }

  private async heldScreen(
    sessionId: string,
    files: ColdRestoreInfo | null,
    take: { seq: number; snapshot: TerminalSnapshot }
  ): Promise<SleptScreen | undefined> {
    const { sleptScreens, refusedScreens } = this.parts.needs
    const slept = sleptScreens.get(sessionId)
    if (slept) {
      return slept
    }
    const kept = this.parts.historyManager?.keptOutput(sessionId) ?? null
    const refused = refusedScreens.get(sessionId)
    const resizeModel = this.parts.historyManager?.hostingResizeModel()
    return refused
      ? await sleptScreenOfRefusedSave(files, kept, refused, sessionId, resizeModel)
      : sleptScreenOfFiles(files, kept, take)
  }

  private async foldHeldScreen(
    sessionId: string,
    slept: SleptScreen | undefined,
    take: TakePendingOutputResult & { snapshot: TerminalSnapshot }
  ): Promise<TerminalSnapshot | null> {
    const resizeModel = this.parts.historyManager?.hostingResizeModel()
    const folded = slept && (await foldOnSleptScreen(slept, take, sessionId, resizeModel))
    if (folded) {
      this.parts.needs.sleptScreens.set(sessionId, sleptScreenAfter(folded, take.seq))
      this.parts.needs.refusedScreens.delete(sessionId)
      if (this.parts.historyManager?.keptOutput(sessionId)) {
        this.parts.historyManager.keepOutput(sessionId, null)
      }
    }
    return folded ?? null
  }

  private async buildDurableHistorySnapshot(
    sessionId: string,
    liveSnapshot: NonNullable<TakePendingOutputResult['snapshot']>,
    pendingRecords: TakePendingOutputResult['records'],
    opts: {
      isFirstTake: boolean
      joinsOverGap: boolean
      retryLocked: boolean
      requiredPreviousPendingOutputSeq?: number
    }
  ): Promise<NonNullable<TakePendingOutputResult['snapshot']>> {
    if (!this.parts.historyReader) {
      return liveSnapshot
    }
    try {
      const fold = {
        historyReader: this.parts.historyReader,
        sessionId,
        liveSnapshot,
        pendingRecords,
        isFirstTake: opts.isFirstTake,
        requiredPreviousPendingOutputSeq: opts.requiredPreviousPendingOutputSeq,
        joinsOverGap: opts.joinsOverGap,
        wslDistro: this.parts.sessions.wslDistros.get(sessionId),
        resizeModel: this.parts.historyManager?.hostingResizeModel()
      }
      return opts.retryLocked
        ? await retryWindowsFileOperationAsync(() => foldDurableHistorySnapshot(fold))
        : await foldDurableHistorySnapshot(fold)
    } catch (error) {
      if (error instanceof TerminalHistoryLockedError) {
        throw error
      }
      console.warn('[history] durable history rebuild failed:', sessionId, error)
      return liveSnapshot
    }
  }
}
