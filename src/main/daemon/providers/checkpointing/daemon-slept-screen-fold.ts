import { loadHeadlessEmulator } from '../../emulation/headless-emulator-loader'
import { ColdRestoreReplayWriter } from '../../history/restoration/cold-restore-replay-writer'
import type { ColdRestorePayload } from '../../history/restoration/cold-restore-payload-cache'
import type { ColdRestoreInfo } from '../../history/restoration/terminal-history-cold-restore-info'
import type { KeptOutput } from '../../history/storage/terminal-history-session-writer'
import {
  getRecoveredHistorySeedSegments,
  sleptScreenSeedSegments
} from '../../history/seed-transfer/terminal-history-seed-segments'
import { historyReplayWindowsPty } from '../../protocol/daemon-history-replay-pty'
import type {
  PendingOutputRecord,
  TakePendingOutputResult
} from '../../protocol/daemon-rpc-contract'
import type { TerminalSnapshot } from '../../protocol/terminal-snapshot'
import { historyDepthRows } from '../../history/restoration/terminal-history-depth'
import {
  buildDurableCheckpointSnapshot,
  joinDrainedOnReplay,
  rebaseLiveOnReplay,
  replayPendingRecords
} from './daemon-durable-history-snapshot'
import { restoreSegments, writeMissingOutputNote } from './daemon-history-row-join'
import { lastSavedTake } from './daemon-take-output'

/** The text a save builds on when the files lack some of it: the daemon keeps only the newest rows,
 *  and joining them to older ones must lose neither. `seq` is the last output take already in it. */
export type SleptScreen = {
  segments: readonly string[]
  /** Output after the segments. */
  records?: readonly PendingOutputRecord[]
  cols: number
  rows: number
  cwd: string | null
  seq: number
  /** Differs from `seq` when output after it could not be read. */
  lastReadSeq?: number
  /** Output between the segments and the records is missing. */
  missesOutput?: boolean
}

export type RefusedScreen = {
  snapshot: TerminalSnapshot
  seq: number
  /** A batch already in it that the log may hold in part. */
  withoutBatchSeq?: number
  lastClearSeq?: number
}

export function sleptScreenOf(payload: ColdRestorePayload): SleptScreen {
  return {
    segments: sleptScreenSeedSegments(payload.scrollback, payload.rows, payload.shellPositionAnsi),
    cols: payload.cols,
    rows: payload.rows,
    cwd: payload.cwd,
    seq: 0
  }
}

/** The files and the output an append could not add to them; undefined when both are empty. */
export function sleptScreenOfFiles(
  files: ColdRestoreInfo | null,
  kept: KeptOutput | null,
  take: RefusedScreen
): SleptScreen | undefined {
  if (!files && !kept) {
    return undefined
  }
  const firstSeq = kept?.seq ?? take.seq
  const savedTake = lastSavedTake(files, firstSeq - 1)
  const lastClearSeq = take.lastClearSeq ?? 0
  const missesOutput = kept !== null && files !== null && savedTake !== kept.seq - 1
  const isClearedSince = missesOutput && lastClearSeq > savedTake && lastClearSeq <= kept.seq
  const shown = isClearedSince ? null : files
  return {
    segments: !shown
      ? []
      : firstSeq === 1
        ? getRecoveredHistorySeedSegments(shown, take.snapshot.historySeedShellPosition)
        : restoreSegments(shown),
    records: kept?.records,
    cols: shown?.cols ?? take.snapshot.cols,
    rows: shown?.rows ?? take.snapshot.rows,
    cwd: files?.cwd ?? null,
    seq: kept?.seq ?? files?.pendingOutputSeq ?? 0,
    // Rows from before a clear up to the kept output are already left out.
    lastReadSeq: kept?.seq ?? savedTake,
    missesOutput
  }
}

/** The live screen, with the rows of an overflow that the daemon still held. */
export async function withOverflowTail(
  take: TakePendingOutputResult & { snapshot: TerminalSnapshot },
  sessionId: string,
  resizeModel: string | null | undefined
): Promise<TerminalSnapshot> {
  const { snapshot, overflowTail: tail } = take
  return tail
    ? await buildDurableCheckpointSnapshot({
        sessionId,
        liveSnapshot: snapshot,
        restoreInfo: { ...tail.base, cwd: tail.base.cwd ?? '' },
        pendingRecords: tail.records,
        isFirstTake: false,
        resizeModel
      })
    : snapshot
}

/** Some output was dropped, but the files still hold the rows from before that. */
export async function joinLiveOnFiles(
  files: ColdRestoreInfo | null,
  take: TakePendingOutputResult & { snapshot: TerminalSnapshot },
  sessionId: string,
  resizeModel: string | null | undefined
): Promise<TerminalSnapshot> {
  const older = sleptScreenOfFiles(files, null, take)
  const joined = older && (await foldOnSleptScreen(older, take, sessionId, resizeModel))
  return joined ?? take.snapshot
}

/** The files, then a refused save that did not include them. */
export async function sleptScreenOfRefusedSave(
  files: ColdRestoreInfo | null,
  kept: KeptOutput | null,
  refused: RefusedScreen,
  sessionId: string,
  resizeModel: string | null | undefined
): Promise<SleptScreen> {
  const older = sleptScreenOfFiles(files, kept, refused)
  const joined =
    older &&
    (await foldOnSleptScreen(
      older,
      { records: [], overflowed: true, ...refused },
      sessionId,
      resizeModel
    ))
  return sleptScreenAfter(joined ?? refused.snapshot, refused.seq)
}

/** What an unwritten save held, for the next one: its output has already left the daemon. */
export function sleptScreenAfter(snapshot: TerminalSnapshot, seq: number): SleptScreen {
  return {
    segments: restoreSegments(snapshot),
    cols: snapshot.cols,
    rows: snapshot.rows,
    cwd: snapshot.cwd,
    seq
  }
}

/** The old rows followed by the live screen; null when that cannot be built, so nothing may be saved. */
export async function foldOnSleptScreen(
  slept: SleptScreen,
  take: TakePendingOutputResult & { snapshot: TerminalSnapshot },
  sessionId: string,
  resizeModel: string | null | undefined
): Promise<TerminalSnapshot | null> {
  const live = take.snapshot
  const { DurableHistoryReplayEmulator } = await loadHeadlessEmulator()
  const emulator = new DurableHistoryReplayEmulator({
    cols: slept.cols,
    rows: slept.rows,
    scrollback: historyDepthRows(),
    windowsPty: historyReplayWindowsPty(resizeModel)
  })
  const replay = new ColdRestoreReplayWriter(emulator)
  try {
    for (const segment of slept.segments) {
      if (!(await replay.write(segment))) {
        return null
      }
    }
    const drained = take.overflowed ? undefined : take.drainedRecords
    const follows = drained !== undefined && take.seq === slept.seq + 1
    // The live screen holds what is missing before the kept output, so that joins with it.
    const keptBeforeLive = follows && slept.missesOutput ? (slept.records ?? []) : null
    if (slept.records && !keptBeforeLive) {
      if (slept.missesOutput && !(await writeMissingOutputNote(emulator, replay, slept.cols))) {
        return null
      }
      if (!(await replayPendingRecords(replay, slept.records))) {
        return null
      }
    }
    if (follows && !keptBeforeLive) {
      const folded = await rebaseLiveOnReplay(
        emulator,
        replay,
        live,
        drained,
        slept.cwd ?? undefined
      )
      // It hands back the live snapshot itself when it fails.
      return folded === live ? null : folded
    }
    return await joinDrainedOnReplay(emulator, replay, {
      sessionId,
      liveSnapshot: live,
      pendingRecords: [...(keptBeforeLive ?? []), ...(drained ?? [])],
      clearsOlderRows: (take.lastClearSeq ?? 0) > (slept.lastReadSeq ?? slept.seq),
      resizeModel,
      baseCwd: slept.cwd
    })
  } catch (error) {
    console.warn('[history] damaged history rebuild failed:', sessionId, error)
    return null
  } finally {
    replay.reportIfSlow(sessionId)
    emulator.dispose()
  }
}
