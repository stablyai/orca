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
import { DESKTOP_TERMINAL_SCROLLBACK_ROWS_DEFAULT } from '#shared/terminal/replay/terminal-scrollback-policy'
import {
  rebaseLiveOnReplay,
  rebaseOnOlderRows,
  replayPendingRecords,
  restoreSegments
} from './daemon-durable-history-snapshot'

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
  // An append can fail after writing all of it.
  const alreadyInLog = kept?.followsLog === true && kept.seq === savedSeq
  return {
    segments: !files
      ? []
      : isFirstTake
        ? getRecoveredHistorySeedSegments(files, take.snapshot.historySeedShellPosition)
        : restoreSegments(files),
    records: alreadyInLog ? [] : kept?.records,
    cols: files?.cols ?? take.snapshot.cols,
    rows: files?.rows ?? take.snapshot.rows,
    cwd: files?.cwd ?? null,
    seq: kept?.seq ?? savedSeq
  }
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
    scrollback: DESKTOP_TERMINAL_SCROLLBACK_ROWS_DEFAULT,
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
    // Output is missing in between, so rows both sides hold cannot be matched: repeat them, lose none.
    return {
      ...rebaseOnOlderRows(live, emulator.serializeNormalBufferHead(0)),
      cwd: live.cwd ?? slept.cwd
    }
  } catch (error) {
    console.warn('[history] damaged history rebuild failed:', sessionId, error)
    return null
  } finally {
    replay.reportIfSlow(sessionId)
    emulator.dispose()
  }
}
