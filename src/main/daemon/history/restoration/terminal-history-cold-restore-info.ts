import type { TerminalOscLinkRange } from '#shared/terminal/links/terminal-osc-link-ranges'
import { movedDistroFolder, movedFolderPath } from '#shared/wsl-move/moved-folder-path'
import type { SessionMeta } from '../storage/terminal-history-metadata'
import type { TerminalModes } from '../../protocol/terminal-modes'
import type { TerminalOwner } from '#shared/terminal/pty/lifecycle/terminal-owner'
import type { TerminalCheckpointFile } from '../../protocol/daemon-checkpoint-file'
import type { TerminalHistoryLogContents } from '../storage/terminal-history-log'
import { historyReplayWindowsPty } from '../../protocol/daemon-history-replay-pty'
import { loadHeadlessEmulator } from '../../emulation/headless-emulator-loader'
import { RESET_GRAPHIC_RENDITION } from '#shared/terminal/protocol/input-modes/terminal-mode-reset-profiles'
import { ColdRestoreReplayWriter } from './cold-restore-replay-writer'
import type { DurableHistoryReplayEmulator } from './durable-history-replay-emulator'
import { historyDepthRows } from './terminal-history-depth'
import { replayIncrementalLogBatches } from './terminal-history-probe'

/** The `pendingOutputSeq` of history whose end is unreadable: no number may prove it complete. */
export const CUT_LOG_SEQ = -1

export type ColdRestoreInfo = {
  snapshotAnsi: string
  scrollbackAnsi: string
  oscLinks?: TerminalOscLinkRange[]
  rehydrateSequences: string
  cwd: string
  cols: number
  rows: number
  scrollbackLines?: number
  pendingOutputSeq?: number
  /** The last take the rows include, also when output after it could not be read. */
  lastReadSeq?: number
  modes: TerminalModes
  pendingEscapeTailAnsi?: string
  lastTitle?: string
  terminalOwner?: TerminalOwner
  startupCommandSent?: boolean
}

export type ColdRestoreDetection =
  | { status: 'none' }
  | {
      status: 'restored'
      sessionId: string
      restoreInfo: ColdRestoreInfo
      hasUnreadableRecovery: boolean
      /** Only the end of the log is missing; `restoreInfo` holds everything before it. */
      isOnlyCutShort?: true
      couldNotRead?: true
      /** No snapshot recorded a folder, so `restoreInfo.cwd` is where the session started. */
      cwdFromSpawn?: true
    }
  /** `couldNotRead`: a read failed, so the files may be fine; without it they were read and are bad. */
  | { status: 'unreadable'; sessionId: string; couldNotRead?: true }

export type IncrementalLogRestore = {
  restoreInfo: ColdRestoreInfo | null
  readFailed: boolean
  isOnlyCutShort?: true
  couldNotRead?: true
  cwdFromSpawn?: true
  /** A continuation took over the replay, so no restore info was serialized. */
  continued?: true
}

/** The emulator holding checkpoint + log, offered before it is serialized. */
export type IncrementalLogReplay = {
  emulator: DurableHistoryReplayEmulator
  /** Carries the replay's yield budget. */
  replay: ColdRestoreReplayWriter
  lastBatchSeq: number
  /** What restoreInfo.cwd would have been. */
  cwd: string
  resizeModel: string | undefined
}

/** Runs inside HistoryReader's replay semaphore (do not re-enter HistoryReader or await I/O); resolve true after taking over the emulator, false leaves it untouched. */
export type IncrementalLogReplayContinuation = (replayed: IncrementalLogReplay) => Promise<boolean>

type RestoredSnapshot = {
  snapshotAnsi: string
  scrollbackAnsi: string
  oscLinks?: TerminalOscLinkRange[]
  rehydrateSequences: string
  cols: number
  rows: number
  scrollbackLines?: number
  pendingOutputSeq?: number
  modes: TerminalModes
  pendingEscapeTailAnsi?: string
  lastTitle?: string
  terminalOwner?: TerminalOwner
}

/** A recorded folder, or its new place when the workspace moved since. */
export function restoredFolder(cwd: string, { movedFolders }: SessionMeta): string {
  return movedFolders
    ? (movedFolderPath(cwd, movedFolders) ?? movedDistroFolder(cwd, movedFolders) ?? cwd)
    : cwd
}

export function coldRestoreInfoFromSnapshot(
  snapshot: RestoredSnapshot,
  cwd: string | null,
  meta: SessionMeta
): ColdRestoreInfo {
  // Older normal-buffer snapshots stored scrollback only in snapshotAnsi.
  const scrollbackAnsi =
    snapshot.scrollbackAnsi || (snapshot.modes?.alternateScreen ? '' : snapshot.snapshotAnsi)
  return {
    snapshotAnsi: snapshot.snapshotAnsi,
    scrollbackAnsi,
    oscLinks: snapshot.oscLinks,
    rehydrateSequences: snapshot.rehydrateSequences,
    cwd: restoredFolder(cwd ?? meta.cwd, meta),
    cols: snapshot.cols,
    rows: snapshot.rows,
    scrollbackLines: snapshot.scrollbackLines,
    pendingOutputSeq: snapshot.pendingOutputSeq,
    modes: snapshot.modes,
    ...(snapshot.pendingEscapeTailAnsi
      ? { pendingEscapeTailAnsi: snapshot.pendingEscapeTailAnsi }
      : {}),
    ...(snapshot.lastTitle ? { lastTitle: snapshot.lastTitle } : {}),
    ...(snapshot.terminalOwner ? { terminalOwner: snapshot.terminalOwner } : {}),
    ...(meta.startupCommandSent ? { startupCommandSent: true } : {})
  }
}

/** Restored text looks like the old session, so say below it that its startup command is gone. */
export async function withStartupCommandNotice(info: ColdRestoreInfo): Promise<ColdRestoreInfo> {
  // An alternate-screen session restores its normal buffer when it has one.
  const field =
    info.modes.alternateScreen && info.scrollbackAnsi ? 'scrollbackAnsi' : 'snapshotAnsi'
  const emulation = await loadHeadlessEmulator().catch(() => null)
  if (!emulation) {
    return info
  }
  const { cols, rows } = info
  const emulator = new emulation.DurableHistoryReplayEmulator({ cols, rows, scrollback: 0 })
  try {
    const modes = info.modes.alternateScreen ? '' : info.rehydrateSequences
    if (!(await new ColdRestoreReplayWriter(emulator).write(modes + info[field]))) {
      return info
    }
    // Start below the last row: the dead process's cursor and margins can sit on rows that must stay.
    // Turn wrapping back on, or a narrow terminal cuts off "was not run again".
    const start = `${emulator.freshShellAfterHistorySequence()}${RESET_GRAPHIC_RENDITION}\x1b[?7h\x1b]8;;\x1b\\`
    const notice = `${start}--- session restored, startup command was not run again ---\r\n`
    return { ...info, [field]: info[field] + notice }
  } catch {
    // The old text without the line beats no terminal.
    return info
  } finally {
    emulator.dispose()
  }
}

function lastWholeBatchSeq(log: TerminalHistoryLogContents): number | undefined {
  const last = log.batches.at(-1)?.seq
  return last !== undefined && last === log.cutBatchSeq ? last - 1 : last
}

// Replay through the daemon emulator to preserve modes, alternate screens and snapshot normalization.
export async function coldRestoreInfoFromIncrementalLog(opts: {
  sessionId: string
  meta: SessionMeta
  checkpoint: TerminalCheckpointFile | null
  log: TerminalHistoryLogContents
  wslDistro?: string
  continueLogReplay?: IncrementalLogReplayContinuation
}): Promise<IncrementalLogRestore> {
  const { meta, checkpoint, log, wslDistro, continueLogReplay } = opts
  const emulation = await loadHeadlessEmulator().catch(() => null)
  if (!emulation) {
    return { restoreInfo: null, readFailed: true, couldNotRead: true }
  }
  const emulator = new emulation.DurableHistoryReplayEmulator({
    cols: checkpoint?.cols ?? meta.cols,
    rows: checkpoint?.rows ?? meta.rows,
    scrollback: historyDepthRows(),
    wslDistro,
    windowsPty: historyReplayWindowsPty(meta.resizeModel)
  })
  const replay = new ColdRestoreReplayWriter(emulator)
  let continuing = false
  try {
    if (checkpoint) {
      if (
        !(await replay.write(checkpoint.scrollbackAnsi ?? '')) ||
        !(await replay.write(checkpoint.rehydrateSequences)) ||
        !(await replay.write(checkpoint.snapshotAnsi)) ||
        !(await replay.write(checkpoint.pendingEscapeTailAnsi ?? ''))
      ) {
        return { restoreInfo: null, readFailed: true }
      }
      emulator.setRestoredOscLinks(checkpoint.oscLinks)
      if (checkpoint.lastTitle) {
        emulator.setLastTitle(checkpoint.lastTitle)
      }
    }
    if (!(await replayIncrementalLogBatches(replay, log.batches))) {
      return { restoreInfo: null, readFailed: true }
    }
    const lastBatchSeq = log.truncatedTail ? CUT_LOG_SEQ : log.batches.at(-1)!.seq
    if (continueLogReplay) {
      continuing = true
      const continued = await continueLogReplay({
        emulator,
        replay,
        lastBatchSeq,
        cwd: restoredFolder(
          emulator.getCwd() ?? meta.lastProbedCwd ?? checkpoint?.cwd ?? meta.cwd,
          meta
        ),
        resizeModel: meta.resizeModel
      })
      if (continued) {
        return { restoreInfo: null, readFailed: false, continued: true }
      }
      continuing = false
    }
    await emulator.limitDeepHistory(replay.replayedBytes)
    const snapshot = emulator.getSnapshot()
    const cwd = snapshot.cwd ?? meta.lastProbedCwd ?? checkpoint?.cwd ?? null
    return {
      restoreInfo: {
        ...coldRestoreInfoFromSnapshot({ ...snapshot, pendingOutputSeq: lastBatchSeq }, cwd, meta),
        lastReadSeq: lastWholeBatchSeq(log) ?? checkpoint?.pendingOutputSeq
      },
      readFailed: log.truncatedTail,
      ...(log.endsInRecordStart ? { isOnlyCutShort: true } : {}),
      ...(cwd === null ? { cwdFromSpawn: true } : {})
    }
  } catch (error) {
    // A checkpoint-only fallback would hand the continuation's caller a base missing the log.
    if (continuing) {
      throw error
    }
    // Degrade to checkpoint-only restore instead of failing spawn.
    return { restoreInfo: null, readFailed: true, couldNotRead: true }
  } finally {
    replay.reportIfSlow(opts.sessionId)
    emulator.dispose()
  }
}
