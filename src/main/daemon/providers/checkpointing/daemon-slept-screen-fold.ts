import { loadHeadlessEmulator } from '../../emulation/headless-emulator-loader'
import { ColdRestoreReplayWriter } from '../../history/restoration/cold-restore-replay-writer'
import type { ColdRestorePayload } from '../../history/restoration/cold-restore-payload-cache'
import { sleptScreenSeedSegments } from '../../history/seed-transfer/terminal-history-seed-segments'
import { historyReplayWindowsPty } from '../../protocol/daemon-history-replay-pty'
import type { TakePendingOutputResult } from '../../protocol/daemon-rpc-contract'
import type { TerminalSnapshot } from '../../protocol/terminal-snapshot'
import { DESKTOP_TERMINAL_SCROLLBACK_ROWS_DEFAULT } from '#shared/terminal/replay/terminal-scrollback-policy'
import { buildFreshShellViewportBlankingSequence } from '#shared/terminal/viewport/terminal-fresh-shell-viewport'
import type { HeldFilesShell } from './daemon-checkpoint-needs'
import {
  rebaseLiveOnReplay,
  rebaseOnOlderRows,
  restoreSegments
} from './daemon-durable-history-snapshot'

/** The text a damaged tab's save builds on: its files cannot supply it, and the daemon keeps only
 *  the newest rows. `seq` is the last output take already in it. */
export type SleptScreen = {
  segments: readonly string[]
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

/** A shell that started without its old rows has them all above it; one that got some repeats those. */
export function sleptScreenOfHeldFiles(
  old: ColdRestorePayload | null,
  shell: HeldFilesShell
): SleptScreen {
  const screen = old ?? { ...shell, scrollback: '' }
  const shellPositionAnsi = shell.position ?? buildFreshShellViewportBlankingSequence(screen.rows)
  return { ...sleptScreenOf({ ...screen, shellPositionAnsi }), seq: shell.seeded ? -1 : 0 }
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
