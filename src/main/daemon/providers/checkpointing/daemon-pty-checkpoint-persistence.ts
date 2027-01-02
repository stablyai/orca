import { retryWindowsFileOperationAsync } from '#shared/file-write/windows-retry-file-operations'
import { foldDurableHistorySnapshot } from './daemon-durable-history-snapshot'
import { DaemonHeldHistoryOutput } from './daemon-held-history-output'
import { joinLiveOnFiles, withOverflowTail, type SleptScreen } from './daemon-slept-screen-fold'
import type { CheckpointNeeds } from './daemon-checkpoint-needs'
import type { DeepSaveSlot } from './daemon-deep-save-slot'
import { recordsOrPlaceholder, takeOutput } from './daemon-take-output'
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
import { historyDepthRows, isDeepHistory } from '../../history/restoration/terminal-history-depth'
import type { HistoryManager } from '../../history/storage/history-manager'
import type { HistoryCheckpointResult } from '../../history/storage/terminal-history-manager-options'
import type { TerminalSnapshot } from '../../protocol/terminal-snapshot'
import type { GetSnapshotResult, TakePendingOutputResult } from '../../protocol/daemon-rpc-contract'
import {
  DRAINED_RECORDS_PROTOCOL_VERSION,
  TAKE_PENDING_OUTPUT_PROTOCOL_VERSION
} from '../../protocol/daemon-protocol-version'
import type { DaemonClient } from '../../transport/client/daemon-client'

type CheckpointPersistenceParts = {
  client: Pick<DaemonClient, 'protocolVersion' | 'request'>
  historyManager: HistoryManager | null
  historyReader: HistoryReader | null
  needs: CheckpointNeeds
  deepSaves: DeepSaveSlot
  sessions: Pick<DaemonPtySessions, 'wslDistros'>
  markSessionDirty: (sessionId: string) => void
}

/** One session's output as the daemon handed it over, and what a save can build on. */
type TakenScreen = {
  take: TakePendingOutputResult & { snapshot: TerminalSnapshot }
  /** The live screen, behind what an overflow left of the output before it. */
  live: TerminalSnapshot
  held: SleptScreen | undefined
  /** The save starts the files over and holds nothing in their place. */
  lacksFiles: boolean
  wasUnsaved: boolean
  missesOutput: boolean
  joinsFiles: boolean
  lastClearSeq: number | undefined
  resizeModel: string | null | undefined
}

function isOwed(checkpoint: HistoryCheckpointResult): boolean {
  return checkpoint === 'retryable' || checkpoint === 'not-written'
}

/** Moves one session's output from the daemon into its history on disk. */
export class DaemonPtyCheckpointPersistence {
  /** A WSL bridge shell's folder read before a final checkpoint (Sleep or quit); that checkpoint keeps it. */
  readonly probedShellCwds = new Map<string, string>()

  private readonly held: DaemonHeldHistoryOutput

  constructor(private readonly parts: CheckpointPersistenceParts) {
    this.held = new DaemonHeldHistoryOutput(parts)
  }

  // Defer without appending so cooldown preserves a consistent log prefix; keep the session dirty for retry.
  async writeSessionCheckpoint(
    sessionId: string,
    opts: { final: boolean; teardown: boolean; joinsUntil?: number }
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
        periodic: !opts.final,
        // Quit tries all refused tabs again after one shared pause.
        tryOnce: opts.final && !opts.teardown,
        joinsUntil: opts.joinsUntil,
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
      this.parts.needs.dropOwed(sessionId)
      return 'done'
    }
    // Taking more first would only move it from the daemon into this app's memory.
    const kept = await this.parts.historyManager?.appendKept(sessionId)
    if (kept === 'not-written' && !this.held.logStaysClosed(sessionId)) {
      return 'deferred'
    }
    if (kept === 'not-written' || kept === 'needs-checkpoint') {
      return await this.replaceFullLog(sessionId, opts.final)
    }
    this.parts.needs.refusedAppends.delete(sessionId)
    const take = await takeOutput(this.parts, { sessionId })
    if (!take) {
      return 'done'
    }
    if (take.overflowed) {
      this.parts.needs.savedRows.delete(sessionId)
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
        joinsUntil: opts.joinsUntil,
        periodic: !opts.final,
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
    this.parts.needs.otherShellFiles.delete(sessionId)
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
    const save = { teardown: false, tryOnce: final, periodic: !final }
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
      if (this.parts.historyManager?.hasWriter(sessionId)) {
        this.parts.needs.oweAfterGap(sessionId)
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
    const { historyManager } = this.parts
    const wasUnsaved = historyManager?.hasUnsavedOutput(sessionId) === true
    if (!wasUnsaved) {
      this.held.dropStaleScreens(sessionId)
    }
    const read = wasUnsaved
      ? await this.held.readFilesOrGiveUp(sessionId, opts.periodic === true)
      : { files: null, startsOver: false }
    if (!read) {
      this.parts.markSessionDirty(sessionId)
      return { checkpoint: 'not-written', snapshot: null }
    }
    const lacksFiles = read.startsOver && !this.held.owesSave(sessionId)
    const taken = await takeOutput(this.parts, {
      sessionId,
      includeSnapshot: true,
      teardownSnapshot: opts.teardown,
      overflowTail: true
    })
    if (!taken?.snapshot || !historyManager) {
      this.parts.needs.dropOwed(sessionId)
      return { checkpoint: 'unavailable', snapshot: taken?.snapshot ?? null }
    }
    const take = { ...taken, snapshot: taken.snapshot }
    // Missing drainedRecords on older daemons cannot mean empty: snapshotting still drained their queue.
    // Teardown records repeat held bytes already emitted; use drainedRecords to avoid replaying them twice.
    const resizeModel = historyManager.hostingResizeModel()
    const live = await withOverflowTail(take, sessionId, resizeModel)
    const held = wasUnsaved
      ? await this.held.screenFor(sessionId, read, {
          seq: take.seq,
          lastClearSeq: take.lastClearSeq,
          snapshot: take.snapshot
        })
      : this.parts.needs.sleptScreens.get(sessionId)
    const missesOutput = opts.forceLiveSnapshot === true || take.overflowed
    const depth = historyDepthRows()
    // Short rows fill the default depth on their own; wide ones do not.
    const joinsFiles =
      missesOutput &&
      (isDeepHistory(depth) ||
        (live.scrollbackLines < depth && Date.now() <= (opts.joinsUntil ?? Infinity)))
    // An older daemon cannot say whether the lost output cleared the scrollback.
    const lastClearSeq = take.lastClearSeq ?? (joinsFiles ? Infinity : undefined)
    const save = {
      take,
      live,
      held,
      lacksFiles,
      wasUnsaved,
      missesOutput,
      joinsFiles,
      lastClearSeq,
      resizeModel
    }
    let durable: TerminalSnapshot | null
    try {
      durable = await this.durableSnapshot(sessionId, save, opts, historyManager)
    } catch (error) {
      if (!(error instanceof TerminalHistoryLockedError)) {
        throw error
      }
      this.held.keepUntilUnlocked(sessionId, take, error, {
        joining: joinsFiles ? { snapshot: live, seq: take.seq, lastClearSeq } : null,
        refusedBefore: wasUnsaved
      })
      this.parts.markSessionDirty(sessionId)
      return { checkpoint: 'not-written', snapshot: take.snapshot }
    }
    if (!durable) {
      // The old files hold more than this save would.
      historyManager.suspendSession(sessionId)
      this.parts.needs.forget(sessionId)
      return { checkpoint: 'unavailable', snapshot: take.snapshot }
    }
    // Every failed rebuild returns the live snapshot itself.
    if (opts.keepLogUnlessDurable && !take.overflowed && durable === take.snapshot) {
      return await this.keepHistoryLog(sessionId, take)
    }
    const joined = await this.held.foldBehindReadableFiles(sessionId, read, {
      snapshot: durable,
      seq: take.seq,
      lastClearSeq
    })
    const snapshot = await this.withProbedCwd(sessionId, joined)
    const checkpoint = await historyManager.checkpoint(sessionId, snapshot, {
      pendingOutputSeq: take.seq,
      tryOnce: opts.tryOnce,
      startsOver: read.startsOver
    })
    if (checkpoint === 'retryable' && opts.keepLogUnlessDurable && !take.overflowed) {
      return await this.keepHistoryLog(sessionId, take)
    }
    return this.settleCheckpoint(sessionId, checkpoint, { ...save, durable, snapshot })
  }

  /** The live screen with every older row that can still be joined to it; null when the files hold more. */
  private async durableSnapshot(
    sessionId: string,
    save: TakenScreen,
    opts: FullSaveOptions,
    historyManager: HistoryManager
  ): Promise<TerminalSnapshot | null> {
    const { take, live, held, lastClearSeq } = save
    if (save.lacksFiles) {
      return await this.held.foldWithoutFiles(sessionId, held, { ...take, snapshot: live })
    }
    if (held || historyManager.keepsDamagedFiles(sessionId)) {
      return await this.held.fold(sessionId, held, { ...take, snapshot: live })
    }
    if (take.drainedRecords !== undefined && !save.missesOutput) {
      const isSeededFirstTake = take.seq === 1 && this.parts.needs.seeded.has(sessionId)
      return await this.buildDurableHistorySnapshot(sessionId, take.snapshot, take.drainedRecords, {
        isFirstTake: take.seq === 1,
        // Compaction keeps the log instead.
        joinsOverGap: !opts.keepLogUnlessDurable,
        retryLocked: opts.teardown,
        lastClearSeq,
        ...(opts.requireContinuityProof === true && !isSeededFirstTake
          ? { requiredPreviousPendingOutputSeq: take.seq - 1 }
          : {})
      })
    }
    if (!save.joinsFiles) {
      return live
    }
    return await joinLiveOnFiles(
      await this.held.readFiles(sessionId),
      { ...take, snapshot: live, lastClearSeq },
      sessionId,
      save.resizeModel
    )
  }

  /** What the disk's answer to a save means for the next one. */
  private settleCheckpoint(
    sessionId: string,
    checkpoint: HistoryCheckpointResult,
    save: TakenScreen & { durable: TerminalSnapshot; snapshot: TerminalSnapshot }
  ): SnapshotCheckpointResult {
    const { needs } = this.parts
    const unsaved = { checkpoint, snapshot: save.take.snapshot }
    if (
      (checkpoint === 'not-written' || checkpoint === 'unavailable') &&
      !this.parts.historyManager?.hasWriter(sessionId)
    ) {
      // The tab closed meanwhile; nothing saves or frees these any more.
      needs.forget(sessionId)
      return unsaved
    }
    if (checkpoint === 'not-written') {
      this.held.holdRefusedSave(sessionId, {
        snapshot: save.durable,
        seq: save.take.seq,
        lastClearSeq: save.lastClearSeq,
        lacksFiles: save.lacksFiles,
        alreadyHeld: save.held !== undefined,
        joinedFiles: save.durable !== save.live,
        refusedBefore: save.wasUnsaved
      })
      this.parts.markSessionDirty(sessionId)
      return unsaved
    }
    if (checkpoint === 'retryable') {
      this.deferLiveCheckpoint(sessionId)
      needs.continuity.delete(sessionId)
      this.parts.markSessionDirty(sessionId)
      return unsaved
    }
    if (checkpoint === 'unavailable') {
      needs.dropOwed(sessionId)
      return unsaved
    }
    needs.noteSaved(sessionId, save.snapshot.scrollbackLines + save.snapshot.rows)
    return { checkpoint: 'committed', snapshot: save.snapshot }
  }

  private async withProbedCwd(
    sessionId: string,
    snapshot: TerminalSnapshot
  ): Promise<TerminalSnapshot> {
    const probedCwd =
      this.probedShellCwds.get(sessionId) ??
      (!snapshot.cwd && !this.parts.sessions.wslDistros.has(sessionId)
        ? await readDaemonLiveSleepCwd(this.parts.client, sessionId)
        : null)
    return probedCwd ? { ...snapshot, cwd: probedCwd } : snapshot
  }

  private owesFullSave(sessionId: string): boolean {
    return this.parts.needs.full.has(sessionId) || this.held.owesSave(sessionId)
  }

  /** Whether appending the newest output is all a deep terminal's files need. */
  isDeepAndComplete(sessionId: string): boolean {
    return (
      this.parts.deepSaves.isDeep(sessionId) &&
      !this.owesFullSave(sessionId) &&
      this.parts.historyManager?.hasUnsavedOutput(sessionId) !== true
    )
  }

  private async buildDurableHistorySnapshot(
    sessionId: string,
    liveSnapshot: NonNullable<TakePendingOutputResult['snapshot']>,
    pendingRecords: TakePendingOutputResult['records'],
    opts: {
      isFirstTake: boolean
      joinsOverGap: boolean
      retryLocked: boolean
      lastClearSeq?: number
      requiredPreviousPendingOutputSeq?: number
    }
  ): Promise<NonNullable<TakePendingOutputResult['snapshot']>> {
    if (!this.parts.historyReader) {
      return liveSnapshot
    }
    try {
      const isLogCut = (await this.parts.historyManager?.isLogCut(sessionId)) === true
      const fold = {
        historyReader: this.parts.historyReader,
        sessionId,
        liveSnapshot,
        pendingRecords,
        isFirstTake: opts.isFirstTake,
        requiredPreviousPendingOutputSeq: opts.requiredPreviousPendingOutputSeq,
        isLogCut,
        // Compaction would otherwise put the live screen alone in place of a log that takes no more.
        joinsOverGap: opts.joinsOverGap || isLogCut,
        lastClearSeq: opts.lastClearSeq,
        isOtherShell: this.parts.needs.otherShellFiles.has(sessionId),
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
