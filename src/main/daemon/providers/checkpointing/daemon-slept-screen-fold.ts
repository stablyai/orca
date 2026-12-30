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
  joinDrainedOnReplay,
  rebaseLiveOnReplay,
  replayPendingRecords
} from './daemon-durable-history-snapshot'
import { clearsNormalScreen } from './daemon-drained-output-screen'
import { restoreSegments } from './daemon-history-row-join'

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
}

export type RefusedScreen = { snapshot: TerminalSnapshot; seq: number }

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
  take: { seq: number; snapshot: TerminalSnapshot }
): SleptScreen | undefined {
  if (!files && !kept) {
    return undefined
  }
  const savedSeq = files?.pendingOutputSeq ?? 0
  const isFirstTake = (kept?.seq ?? take.seq) === 1
  return {
    segments: !files
      ? []
      : isFirstTake
        ? getRecoveredHistorySeedSegments(files, take.snapshot.historySeedShellPosition)
        : restoreSegments(files),
    records: kept?.records,
    cols: files?.cols ?? take.snapshot.cols,
    rows: files?.rows ?? take.snapshot.rows,
    cwd: files?.cwd ?? null,
    seq: kept?.seq ?? savedSeq
  }
}

/** Some output was dropped, but the files still hold the rows from before that. */
export async function joinLiveOnFiles(
  readFiles: () => Promise<ColdRestoreInfo | null>,
  take: TakePendingOutputResult & { snapshot: TerminalSnapshot },
  sessionId: string,
  resizeModel: string | null | undefined
): Promise<TerminalSnapshot> {
  if (clearsOlderRows(take)) {
    // A copy, so a refused save does not join it to the files later.
    return { ...take.snapshot }
  }
  const older = sleptScreenOfFiles(await readFiles(), null, take)
  const joined = older && (await foldOnSleptScreen(older, take, sessionId, resizeModel))
  return joined ?? take.snapshot
}

function clearsOlderRows(take: TakePendingOutputResult): boolean {
  const { overflowed, overflowCleared, overflowTail: tail } = take
  return (
    overflowed &&
    (overflowCleared ??
      (tail !== undefined &&
        clearsNormalScreen(tail.records, { before: tail.base.modes.alternateScreen })))
  )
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
  if (clearsOlderRows(take)) {
    return { ...live, cwd: live.cwd ?? slept.cwd }
  }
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
    if (slept.records && !(await replayPendingRecords(replay, slept.records))) {
      return null
    }
    if (!take.overflowed && take.drainedRecords && take.seq === slept.seq + 1) {
      const folded = await rebaseLiveOnReplay(
        emulator,
        replay,
        live,
        take.drainedRecords,
        slept.cwd ?? undefined
      )
      // It hands back the live snapshot itself when it fails.
      return folded === live ? null : folded
    }
    return await joinDrainedOnReplay(emulator, replay, {
      sessionId,
      liveSnapshot: live,
      pendingRecords: take.overflowed ? [] : (take.drainedRecords ?? []),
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
