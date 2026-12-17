import type { TerminalOscLinkRange } from '../../../../shared/terminal/links/terminal-osc-link-ranges'
import type { SessionMeta } from '../storage/terminal-history-metadata'
import type { TerminalSnapshot } from '../../protocol/terminal-snapshot'
import type { TerminalModes } from '../../protocol/terminal-modes'
import type { TerminalOwner } from '../../../../shared/terminal/pty/lifecycle/terminal-owner'
import type { TerminalCheckpointFile } from '../../protocol/daemon-checkpoint-file'
import type { TerminalHistoryLogContents } from '../storage/terminal-history-log'
import { DESKTOP_TERMINAL_SCROLLBACK_ROWS_DEFAULT as DAEMON_RESTORE_SCROLLBACK_ROWS } from '../../../../shared/terminal/replay/terminal-scrollback-policy'
import { historyReplayWindowsPty } from '../../protocol/daemon-history-replay-pty'
import { loadHeadlessEmulator } from '../../emulation/headless-emulator-loader'
import { ColdRestoreReplayWriter } from './cold-restore-replay-writer'
import type { DurableHistoryReplayEmulator } from './durable-history-replay-emulator'
import { replayIncrementalLogBatches } from './terminal-history-probe'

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
  modes: TerminalModes
  pendingEscapeTailAnsi?: string
  lastTitle?: string
  terminalOwner?: TerminalOwner
}

export type ColdRestoreDetection =
  | { status: 'none' }
  | {
      status: 'restored'
      sessionId: string
      restoreInfo: ColdRestoreInfo
      hasUnreadableRecovery: boolean
      /** Only a successfully replayed torn log can be compared with the surviving daemon. */
      matchesLive?: (live: TerminalSnapshot | null) => boolean
      /** No snapshot recorded a folder, so `restoreInfo.cwd` is where the session started. */
      cwdFromSpawn?: true
    }
  | { status: 'unreadable'; sessionId: string }

export type IncrementalLogRestore = {
  restoreInfo: ColdRestoreInfo | null
  readFailed: boolean
  matchesLive?: (live: TerminalSnapshot | null) => boolean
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
    cwd: cwd ?? meta.cwd,
    cols: snapshot.cols,
    rows: snapshot.rows,
    scrollbackLines: snapshot.scrollbackLines,
    pendingOutputSeq: snapshot.pendingOutputSeq,
    modes: snapshot.modes,
    ...(snapshot.pendingEscapeTailAnsi
      ? { pendingEscapeTailAnsi: snapshot.pendingEscapeTailAnsi }
      : {}),
    ...(snapshot.lastTitle ? { lastTitle: snapshot.lastTitle } : {}),
    ...(snapshot.terminalOwner ? { terminalOwner: snapshot.terminalOwner } : {})
  }
}

// Replay through the daemon emulator to preserve modes, alternate screens and snapshot normalization.
export async function coldRestoreInfoFromIncrementalLog(opts: {
  sessionId: string
  meta: SessionMeta
  checkpoint: TerminalCheckpointFile | null
  log: TerminalHistoryLogContents
  wslDistro?: string
  continueLogReplay?: IncrementalLogReplayContinuation
  liveScrollbackRows?: number
}): Promise<IncrementalLogRestore> {
  const { meta, checkpoint, log, wslDistro, continueLogReplay } = opts
  let emulator: DurableHistoryReplayEmulator | undefined
  let replay: ColdRestoreReplayWriter | undefined
  let continuing = false
  try {
    const { DurableHistoryReplayEmulator } = await loadHeadlessEmulator()
    emulator = new DurableHistoryReplayEmulator({
      cols: checkpoint?.cols ?? meta.cols,
      rows: checkpoint?.rows ?? meta.rows,
      scrollback: DAEMON_RESTORE_SCROLLBACK_ROWS,
      wslDistro,
      windowsPty: historyReplayWindowsPty(meta.resizeModel)
    })
    replay = new ColdRestoreReplayWriter(emulator)
    if (checkpoint) {
      if (
        !(await replay.write(checkpoint.scrollbackAnsi ?? '')) ||
        !(await replay.write(checkpoint.rehydrateSequences)) ||
        !(await replay.write(checkpoint.snapshotAnsi))
      ) {
        return { restoreInfo: null, readFailed: true }
      }
      await emulator.applyKittyKeyboardFlags(checkpoint.modes.kittyKeyboardFlags ?? 0)
      if (!(await replay.write(checkpoint.pendingEscapeTailAnsi ?? ''))) {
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
    const lastBatch = log.batches.at(-1)!
    if (continueLogReplay) {
      continuing = true
      const continued = await continueLogReplay({
        emulator,
        replay,
        lastBatchSeq: lastBatch.seq,
        cwd: emulator.getCwd() ?? meta.lastProbedCwd ?? checkpoint?.cwd ?? meta.cwd,
        resizeModel: meta.resizeModel
      })
      if (continued) {
        return { restoreInfo: null, readFailed: false, continued: true }
      }
      continuing = false
    }
    const snapshot = emulator.getSnapshot()
    const cwd = snapshot.cwd ?? meta.lastProbedCwd ?? checkpoint?.cwd ?? null
    const restoreInfo = coldRestoreInfoFromSnapshot(
      { ...snapshot, pendingOutputSeq: lastBatch.seq },
      cwd,
      meta
    )
    return {
      restoreInfo,
      readFailed: log.truncatedTail,
      matchesLive:
        log.truncatedTail && opts.liveScrollbackRows !== undefined
          ? emulator.captureLiveComparison(
              snapshot,
              opts.liveScrollbackRows,
              lastBatch.seq,
              restoreInfo.cwd
            )
          : undefined,
      ...(cwd === null ? { cwdFromSpawn: true } : {})
    }
  } catch (error) {
    // A checkpoint-only fallback would hand the continuation's caller a base missing the log.
    if (continuing) {
      throw error
    }
    // Degrade to checkpoint-only restore instead of failing spawn.
    return { restoreInfo: null, readFailed: true }
  } finally {
    replay?.reportIfSlow(opts.sessionId)
    emulator?.dispose()
  }
}
