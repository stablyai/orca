import { buildDurableCheckpointSnapshot } from './daemon-durable-history-snapshot'
import {
  foldOnSleptScreen,
  sleptScreenAfter,
  sleptScreenOfFiles,
  sleptScreenOfRefusedSave,
  type RefusedScreen,
  type SleptScreen
} from './daemon-slept-screen-fold'
import { recordsOrPlaceholder } from './daemon-take-output'
import type { CheckpointNeeds } from './daemon-checkpoint-needs'
import type { DaemonPtySessions } from '../adapter/daemon-pty-sessions'
import {
  TerminalHistoryLockedError,
  type HistoryReader
} from '../../history/restoration/history-reader'
import type { ColdRestoreInfo } from '../../history/restoration/terminal-history-cold-restore-info'
import type { HistoryManager } from '../../history/storage/history-manager'
import type { TerminalSnapshot } from '../../protocol/terminal-snapshot'
import type { TakePendingOutputResult } from '../../protocol/daemon-rpc-contract'

// 60 s of periodic saves. Counting them, not the clock, leaves out a computer's sleep.
const MAX_REFUSED_SAVES = 12
// 10 minutes: a virus scanner or a backup can hold files that are fine for more than one.
const MAX_UNREADABLE_SAVES = 120

type HeldHistoryOutputParts = {
  historyManager: HistoryManager | null
  historyReader: HistoryReader | null
  needs: CheckpointNeeds
  sessions: Pick<DaemonPtySessions, 'inventory' | 'wslDistros'>
}

/** `files` are only what could still be read when the save starts them over. */
type HistoryFilesRead = { files: ColdRestoreInfo | null; startsOver: boolean }

/** Output a refused save left out of the files, and what the next save builds on. */
export class DaemonHeldHistoryOutput {
  constructor(private readonly parts: HeldHistoryOutputParts) {}

  owesSave(sessionId: string): boolean {
    const history = this.parts.historyManager
    if (history?.keepsDamagedFiles(sessionId)) {
      return !history.isSessionDisabled(sessionId)
    }
    this.dropStaleScreens(sessionId)
    return this.parts.needs.sleptScreens.has(sessionId)
  }

  /** A new shell on the same tab starts from the files, not from what an old save held. */
  dropStaleScreens(sessionId: string): void {
    const history = this.parts.historyManager
    if (!history?.keepsDamagedFiles(sessionId) && !history?.hasUnsavedOutput(sessionId)) {
      this.parts.needs.dropHeldScreens(sessionId)
    }
  }

  /** A log that stays closed must not keep output out of the checkpoint as well. */
  logStaysClosed(sessionId: string): boolean {
    const { refusedAppends } = this.parts.needs
    const saves = (refusedAppends.get(sessionId) ?? 0) + 1
    refusedAppends.set(sessionId, saves)
    return saves > MAX_REFUSED_SAVES
  }

  /** Null while the files may still become readable; then what can be read, for a save that starts them over. */
  async readFilesOrGiveUp(sessionId: string, periodic: boolean): Promise<HistoryFilesRead | null> {
    const { unreadableFiles } = this.parts.needs
    try {
      const files = await this.readFiles(sessionId)
      unreadableFiles.delete(sessionId)
      return { files, startsOver: false }
    } catch (error) {
      if (!(error instanceof TerminalHistoryLockedError)) {
        throw error
      }
    }
    if (!periodic) {
      return null
    }
    const { historyReader } = this.parts
    const isFolderMissing = (await historyReader?.isOnlySessionFolderMissing(sessionId)) === true
    if (!isFolderMissing && (await historyReader?.isSessionFolderMissing(sessionId))) {
      return null
    }
    const before = unreadableFiles.get(sessionId)
    const saves = before?.isFolderMissing === isFolderMissing ? before.saves + 1 : 1
    unreadableFiles.set(sessionId, { isFolderMissing, saves })
    if (saves <= (isFolderMissing ? MAX_REFUSED_SAVES : MAX_UNREADABLE_SAVES)) {
      return null
    }
    console.warn('[history] saved files stayed unreadable; starting them over:', sessionId)
    return { files: await this.readFiles(sessionId, false), startsOver: true }
  }

  async readFiles(sessionId: string, throwIfLocked = true): Promise<ColdRestoreInfo | null> {
    if (!this.parts.historyReader) {
      return null
    }
    if (this.owesSave(sessionId)) {
      if (throwIfLocked && (await this.parts.historyReader.isSessionFolderMissing(sessionId))) {
        throw new TerminalHistoryLockedError()
      }
      return null
    }
    const kept = this.parts.historyManager?.keptOutput(sessionId)
    const files = await this.parts.historyReader.detectColdRestore(sessionId, {
      ignoreCleanEnd: true,
      throwIfLocked,
      runningShell: { id: this.parts.sessions.inventory.runningIncarnation(sessionId) },
      isLogCut: await this.parts.historyManager?.isLogCut(sessionId),
      withoutBatchSeq: kept?.followsLog
        ? kept.seq
        : this.parts.needs.refusedScreens.get(sessionId)?.withoutBatchSeq,
      wslDistro: this.parts.sessions.wslDistros.get(sessionId)
    })
    return files && this.parts.needs.otherShellFiles.has(sessionId)
      ? { ...files, pendingOutputSeq: 0, lastReadSeq: 0 }
      : files
  }

  async screenFor(
    sessionId: string,
    read: HistoryFilesRead,
    take: RefusedScreen
  ): Promise<SleptScreen | undefined> {
    const files = read.startsOver ? null : read.files
    const { sleptScreens, refusedScreens } = this.parts.needs
    const slept = sleptScreens.get(sessionId)
    if (slept) {
      return slept
    }
    const kept = this.parts.historyManager?.keptOutput(sessionId) ?? null
    const refused = refusedScreens.get(sessionId)
    return refused
      ? await sleptScreenOfRefusedSave(
          files,
          kept,
          refused,
          sessionId,
          this.parts.historyManager?.hostingResizeModel()
        )
      : sleptScreenOfFiles(files, kept, take)
  }

  async fold(
    sessionId: string,
    slept: SleptScreen | undefined,
    take: TakePendingOutputResult & { snapshot: TerminalSnapshot }
  ): Promise<TerminalSnapshot | null> {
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
      this.parts.needs.refusedScreens.delete(sessionId)
      if (this.parts.historyManager?.keptOutput(sessionId)) {
        this.parts.historyManager.keepOutput(sessionId, null)
      }
    }
    return folded
  }

  /** Everything still known without the files. */
  async foldWithoutFiles(
    sessionId: string,
    held: SleptScreen | undefined,
    take: TakePendingOutputResult & { snapshot: TerminalSnapshot }
  ): Promise<TerminalSnapshot | null> {
    const resizeModel = this.parts.historyManager?.hostingResizeModel()
    return held
      ? await foldOnSleptScreen(held, take, sessionId, resizeModel)
      : await buildDurableCheckpointSnapshot({
          sessionId,
          liveSnapshot: take.snapshot,
          restoreInfo: null,
          pendingRecords: take.overflowed ? [] : (take.drainedRecords ?? []),
          isFirstTake: false,
          resizeModel
        })
  }

  /** Puts what a save that starts the files over could still read in front of it. */
  async foldBehindReadableFiles(
    sessionId: string,
    { files, startsOver }: HistoryFilesRead,
    save: RefusedScreen
  ): Promise<TerminalSnapshot> {
    const older = startsOver ? sleptScreenOfFiles(files, null, save) : undefined
    const joined =
      older &&
      (await foldOnSleptScreen(
        older,
        { records: [], overflowed: true, ...save },
        sessionId,
        this.parts.historyManager?.hostingResizeModel()
      ))
    return joined ?? save.snapshot
  }

  /** `joining`: the live screen of a save that was to join the files it could not read. */
  keepUntilUnlocked(
    sessionId: string,
    take: TakePendingOutputResult,
    error: TerminalHistoryLockedError,
    opts: { joining: RefusedScreen | null; refusedBefore: boolean }
  ): void {
    const { needs, historyManager } = this.parts
    if (opts.joining) {
      this.holdRefusedSave(sessionId, {
        ...opts.joining,
        lacksFiles: false,
        alreadyHeld: false,
        joinedFiles: false,
        refusedBefore: opts.refusedBefore
      })
      historyManager?.keepOutput(sessionId, null, error)
      return
    }
    historyManager?.keepOutput(
      sessionId,
      {
        seq: take.seq,
        records: recordsOrPlaceholder(take.drainedRecords),
        followsLog: !needs.full.has(sessionId)
      },
      error
    )
  }

  holdRefusedSave(
    sessionId: string,
    save: {
      snapshot: TerminalSnapshot
      seq: number
      lastClearSeq?: number
      lacksFiles: boolean
      alreadyHeld: boolean
      joinedFiles: boolean
      refusedBefore: boolean
    }
  ): void {
    const { needs } = this.parts
    const { snapshot, seq, lastClearSeq } = save
    if (save.lacksFiles) {
      this.holdWithoutFiles(sessionId, { snapshot, seq, lastClearSeq })
    } else if (!save.alreadyHeld && save.joinedFiles) {
      needs.sleptScreens.set(sessionId, sleptScreenAfter(snapshot, seq))
    } else if (!save.alreadyHeld) {
      needs.refusedScreens.set(sessionId, { snapshot, seq, lastClearSeq })
    }
    needs.full.add(sessionId)
    // Most locks are gone by the next save; only a disk that keeps refusing gets the usual pause.
    if (save.refusedBefore) {
      needs.lastFullAt.set(sessionId, Date.now())
    } else {
      needs.lastFullAt.delete(sessionId)
    }
  }

  /** The files are still the only place with their rows, so the next save has to read them again. */
  private holdWithoutFiles(sessionId: string, screen: RefusedScreen): void {
    const { needs, historyManager } = this.parts
    const kept = historyManager?.keptOutput(sessionId)
    const before = needs.refusedScreens.get(sessionId)
    needs.refusedScreens.set(sessionId, {
      ...screen,
      lastClearSeq: screen.lastClearSeq ?? before?.lastClearSeq,
      withoutBatchSeq: kept?.followsLog ? kept.seq : before?.withoutBatchSeq
    })
    historyManager?.keepOutput(sessionId, null)
  }
}
