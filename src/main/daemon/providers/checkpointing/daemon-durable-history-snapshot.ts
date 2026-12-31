import { loadHeadlessEmulator } from '../../emulation/headless-emulator-loader'
import { ColdRestoreReplayWriter } from '../../history/restoration/cold-restore-replay-writer'
import { DESKTOP_TERMINAL_SCROLLBACK_ROWS_DEFAULT as DAEMON_RESTORE_SCROLLBACK_ROWS } from '../../../../shared/terminal/replay/terminal-scrollback-policy'
import { historyDepthRows } from '../../history/restoration/terminal-history-depth'
import {
  DAEMON_HISTORY_RESIZE_MODEL,
  historyReplayWindowsPty
} from '../../protocol/daemon-history-replay-pty'
import type {
  DurableHistoryReplayEmulator,
  NormalBufferRows
} from '../../history/restoration/durable-history-replay-emulator'
import { isValidTerminalHistorySize } from '../../history/restoration/terminal-history-dimensions'
import { getRecoveredHistorySeedSegments } from '../../history/seed-transfer/terminal-history-seed-segments'
import { replayTerminalSnapshot } from '../../history/restoration/terminal-checkpoint-serializer'
import {
  asStartedInAlternate,
  endsAlike,
  readDrainedOutputScreen
} from './daemon-drained-output-screen'
import { lastSavedTake } from './daemon-take-output'
import {
  joinLiveOnReplay,
  readLiveRows,
  rebaseOnOlderRows,
  restoreSegments
} from './daemon-history-row-join'
import {
  CUT_LOG_SEQ,
  type ColdRestoreInfo,
  type IncrementalLogReplay
} from '../../history/restoration/terminal-history-cold-restore-info'
import type { HistoryReader } from '../../history/restoration/history-reader'
import type { PendingOutputRecord } from '../../protocol/daemon-rpc-contract'
import type { TerminalSnapshot } from '../../protocol/terminal-snapshot'

/** Rebase live on disk history, replaying checkpoint, log and pending records through one emulator when it can. */
export async function foldDurableHistorySnapshot(opts: {
  historyReader: HistoryReader
  sessionId: string
  liveSnapshot: TerminalSnapshot
  pendingRecords: readonly PendingOutputRecord[]
  isFirstTake: boolean
  requiredPreviousPendingOutputSeq?: number
  wslDistro?: string
  resizeModel?: string | null
  /** Output between the files and live is missing: keep both, instead of live alone. */
  joinsOverGap?: boolean
  lastClearSeq?: number
  /** The files still carry the take numbers of an earlier shell. */
  isOtherShell?: boolean
  shellId?: string
  isLogCut?: boolean
}): Promise<TerminalSnapshot> {
  const { liveSnapshot, pendingRecords } = opts
  const requiredSeq = opts.requiredPreviousPendingOutputSeq
  const missesOutputAfter = (savedSeq: number | undefined): boolean =>
    savedSeq === CUT_LOG_SEQ ||
    (requiredSeq !== undefined && (opts.isOtherShell === true || savedSeq !== requiredSeq))
  const folded: { snapshot?: TerminalSnapshot } = {}
  // Seeds and idle folds read the serialized restore info; any other fold extends the log replay in place.
  const continueLogReplay =
    pendingRecords.length > 0 && !opts.isFirstTake
      ? async (replayed: IncrementalLogReplay): Promise<boolean> => {
          if (missesOutputAfter(replayed.lastBatchSeq)) {
            if (opts.joinsOverGap) {
              return false
            }
            console.warn(
              '[history] durable continuity unproven; using live snapshot:',
              opts.sessionId
            )
            folded.snapshot = liveSnapshot
            return true
          }
          if (replayed.isShellUnknown && requiredSeq !== undefined) {
            return false
          }
          if (replaysLikeConpty(replayed.resizeModel) !== replaysLikeConpty(opts.resizeModel)) {
            return false
          }
          try {
            folded.snapshot = await rebaseLiveOnReplay(
              replayed.emulator,
              replayed.replay,
              liveSnapshot,
              pendingRecords,
              replayed.cwd
            )
          } catch (error) {
            console.warn('[history] durable snapshot rebuild failed:', error)
            folded.snapshot = liveSnapshot
          }
          return true
        }
      : undefined
  const restoreInfo = await opts.historyReader.detectColdRestore(opts.sessionId, {
    ignoreCleanEnd: true,
    throwIfLocked: true,
    wslDistro: opts.wslDistro,
    runningShell: { id: opts.shellId },
    isLogCut: opts.isLogCut,
    ...(continueLogReplay ? { continueLogReplay } : {})
  })
  if (folded.snapshot) {
    return folded.snapshot
  }
  const hasGap =
    (!opts.isFirstTake || requiredSeq !== undefined) &&
    missesOutputAfter(restoreInfo?.pendingOutputSeq)
  const savedTake = opts.isOtherShell ? 0 : lastSavedTake(restoreInfo, requiredSeq ?? Infinity)
  if ((!restoreInfo && !opts.isFirstTake) || (hasGap && !opts.joinsOverGap)) {
    console.warn('[history] durable continuity unproven; using live snapshot:', opts.sessionId)
    return liveSnapshot
  }
  return await buildDurableCheckpointSnapshot({
    sessionId: opts.sessionId,
    liveSnapshot,
    restoreInfo,
    pendingRecords,
    isFirstTake: opts.isFirstTake,
    resizeModel: opts.resizeModel,
    hasGap,
    needsRowProof: !hasGap && requiredSeq !== undefined && restoreInfo?.isShellUnknown === true,
    joinsOverGap: opts.joinsOverGap,
    clearsOlderRows: (opts.lastClearSeq ?? 0) > savedTake,
    // The part that was cut off may have held a clear.
    mayHaveCleared:
      opts.lastClearSeq === undefined &&
      restoreInfo?.pendingOutputSeq === CUT_LOG_SEQ &&
      !opts.isFirstTake &&
      !opts.isOtherShell
  })
}

function replaysLikeConpty(resizeModel: string | null | undefined): boolean {
  return resizeModel === DAEMON_HISTORY_RESIZE_MODEL
}

/** Live owns current state; disk contributes only normal-buffer rows evicted from live. */
export async function buildDurableCheckpointSnapshot(opts: {
  sessionId: string
  liveSnapshot: TerminalSnapshot
  restoreInfo: ColdRestoreInfo | null
  pendingRecords: readonly PendingOutputRecord[]
  /** Records span the live session's whole life, so restoreInfo is the base it was seeded from. */
  isFirstTake: boolean
  /** The hosting daemon's, which recorded pendingRecords; absent or null means xterm's. */
  resizeModel?: string | null
  /** pendingRecords do not follow restoreInfo. */
  hasGap?: boolean
  /** Only the take number says that pendingRecords follow restoreInfo, and another shell may have counted it. */
  needsRowProof?: boolean
  joinsOverGap?: boolean
  /** With a gap: the scrollback was cleared after restoreInfo was saved. */
  clearsOlderRows?: boolean
  mayHaveCleared?: boolean
}): Promise<TerminalSnapshot> {
  const { liveSnapshot, restoreInfo, pendingRecords } = opts
  if (!restoreInfo && pendingRecords.length === 0) {
    return liveSnapshot
  }
  // First-fold seeds reset terminal modes, so the original disk checkpoint cannot substitute for live.
  if (
    restoreInfo &&
    pendingRecords.length === 0 &&
    !opts.isFirstTake &&
    !opts.hasGap &&
    !opts.needsRowProof &&
    diskCheckpointAgreesWithLive(restoreInfo, liveSnapshot)
  ) {
    return diskCheckpointWithLiveIdentity(restoreInfo, liveSnapshot)
  }

  let emulator: DurableHistoryReplayEmulator | undefined
  let replay: ColdRestoreReplayWriter | undefined
  try {
    const { DurableHistoryReplayEmulator } = await loadHeadlessEmulator()
    emulator = new DurableHistoryReplayEmulator({
      cols: restoreInfo?.cols ?? liveSnapshot.cols,
      rows: restoreInfo?.rows ?? liveSnapshot.rows,
      scrollback: historyDepthRows(),
      windowsPty: historyReplayWindowsPty(opts.resizeModel)
    })
    replay = new ColdRestoreReplayWriter(emulator)
    if (restoreInfo) {
      // Match the live seed even when the original checkpoint held a dead TUI's alternate screen.
      const segments = opts.isFirstTake
        ? getRecoveredHistorySeedSegments(restoreInfo, liveSnapshot.historySeedShellPosition)
        : restoreSegments(restoreInfo)
      for (const segment of segments) {
        if (!(await replay.write(segment))) {
          return liveSnapshot
        }
      }
    }
    if (opts.hasGap) {
      return await joinDrainedOnReplay(emulator, replay, {
        ...opts,
        baseCwd: restoreInfo?.cwd
      })
    }
    if (opts.needsRowProof) {
      if (!(await replaysToLive(emulator, replay, liveSnapshot, pendingRecords))) {
        return opts.joinsOverGap
          ? await buildDurableCheckpointSnapshot({ ...opts, needsRowProof: false, hasGap: true })
          : liveSnapshot
      }
      return await rebaseLiveOnReplay(emulator, replay, liveSnapshot, [], restoreInfo?.cwd)
    }
    return await rebaseLiveOnReplay(
      emulator,
      replay,
      liveSnapshot,
      pendingRecords,
      restoreInfo?.cwd
    )
  } catch (error) {
    console.warn('[history] durable snapshot rebuild failed:', error)
    return liveSnapshot
  } finally {
    replay?.reportIfSlow(opts.sessionId)
    emulator?.dispose()
  }
}

async function replaysToLive(
  emulator: DurableHistoryReplayEmulator,
  replay: ColdRestoreReplayWriter,
  live: TerminalSnapshot,
  records: readonly PendingOutputRecord[]
): Promise<boolean> {
  if (
    !(await replayPendingRecords(replay, records)) ||
    !isValidTerminalHistorySize(live.cols, live.rows)
  ) {
    return false
  }
  await replay.resize(live.cols, live.rows)
  return endsAlike(emulator.readNormalBufferRows(), await readLiveRows(live))
}

/** Like joinLiveOnReplay, with the output drained for this save: live may no longer hold all of it. */
export async function joinDrainedOnReplay(
  emulator: DurableHistoryReplayEmulator,
  replay: ColdRestoreReplayWriter,
  opts: {
    sessionId: string
    liveSnapshot: TerminalSnapshot
    pendingRecords: readonly PendingOutputRecord[]
    resizeModel?: string | null
    clearsOlderRows?: boolean
    /** An older daemon cannot tell; older rows then stay only where the newer ones repeat them. */
    mayHaveCleared?: boolean
    baseCwd: string | null | undefined
  }
): Promise<TerminalSnapshot> {
  const { liveSnapshot, baseCwd } = opts
  const readRows = (): Promise<NormalBufferRows> => readLiveRows(liveSnapshot)
  const replayRows = (records: readonly PendingOutputRecord[]): Promise<NormalBufferRows> =>
    replayNormalRows(records, liveSnapshot, opts.resizeModel)
  let { pendingRecords } = opts
  if (
    pendingRecords.some(({ kind }) => kind === 'resize') &&
    !endsAlike(await replayRows(pendingRecords), await readRows())
  ) {
    // Output before a recorded resize has the files' size, unless a resize is missing too: live's rows tell.
    pendingRecords = [{ kind: 'resize', ...emulator.size }, ...pendingRecords]
  }
  const { startsInAlternate, clearsNormal } = await readDrainedOutputScreen(
    pendingRecords,
    { inAlternate: liveSnapshot.modes.alternateScreen, readRows },
    replayRows
  )
  const newer = await buildDurableCheckpointSnapshot({
    ...opts,
    pendingRecords: startsInAlternate ? asStartedInAlternate(pendingRecords) : pendingRecords,
    restoreInfo: null,
    isFirstTake: false,
    hasGap: false
  })
  if (clearsNormal || opts.clearsOlderRows) {
    return { ...newer, cwd: newer.cwd ?? baseCwd ?? null }
  }
  const startsAfterGap = newer.scrollbackLines > liveSnapshot.scrollbackLines
  return await joinLiveOnReplay(emulator, replay, newer, baseCwd, {
    repeatsOldRows: !startsAfterGap,
    onlyIfRepeated: opts.mayHaveCleared === true
  })
}

async function replayNormalRows(
  records: readonly PendingOutputRecord[],
  live: TerminalSnapshot,
  resizeModel: string | null | undefined
): Promise<NormalBufferRows> {
  const { DurableHistoryReplayEmulator } = await loadHeadlessEmulator()
  const emulator = new DurableHistoryReplayEmulator({
    cols: live.cols,
    rows: live.rows,
    scrollback: DAEMON_RESTORE_SCROLLBACK_ROWS,
    windowsPty: historyReplayWindowsPty(resizeModel)
  })
  try {
    const replay = new ColdRestoreReplayWriter(emulator)
    await replayPendingRecords(replay, records)
    if (isValidTerminalHistorySize(live.cols, live.rows)) {
      await replay.resize(live.cols, live.rows)
    }
    return emulator.readNormalBufferRows()
  } finally {
    emulator.dispose()
  }
}

/** Finish a replay that holds the durable base; any failure yields live unchanged. */
export async function rebaseLiveOnReplay(
  emulator: DurableHistoryReplayEmulator,
  replay: ColdRestoreReplayWriter,
  liveSnapshot: TerminalSnapshot,
  pendingRecords: readonly PendingOutputRecord[],
  baseCwd: string | undefined
): Promise<TerminalSnapshot> {
  if (!(await replayPendingRecords(replay, pendingRecords))) {
    return liveSnapshot
  }
  if (!isValidTerminalHistorySize(liveSnapshot.cols, liveSnapshot.rows)) {
    return liveSnapshot
  }
  // Bottom-relative row counts require both buffers to wrap on the same grid.
  await replay.resize(liveSnapshot.cols, liveSnapshot.rows)
  await emulator.limitDeepHistory(replay.replayedBytes)
  const head = emulator.serializeNormalBufferHead(liveSnapshot.scrollbackLines + liveSnapshot.rows)
  return {
    ...rebaseOnOlderRows(liveSnapshot, head),
    ...(!liveSnapshot.cwd && baseCwd ? { cwd: baseCwd } : {})
  }
}

function diskCheckpointAgreesWithLive(info: ColdRestoreInfo, live: TerminalSnapshot): boolean {
  return (
    info.cols === live.cols &&
    info.rows === live.rows &&
    info.rehydrateSequences === live.rehydrateSequences &&
    info.modes.kittyKeyboardFlags === live.modes.kittyKeyboardFlags &&
    (!live.modes.alternateScreen || info.snapshotAnsi === live.snapshotAnsi)
  )
}

function diskCheckpointWithLiveIdentity(
  info: ColdRestoreInfo,
  live: TerminalSnapshot
): TerminalSnapshot {
  const {
    terminalOwner: _diskOwner,
    pendingOutputSeq: _diskSeq,
    lastTitle: _diskTitle,
    isShellUnknown: _isShellUnknown,
    ...disk
  } = info
  return {
    ...disk,
    ...(live.lastTitle ? { lastTitle: live.lastTitle } : {}),
    // Normal-screen snapshotAnsi already includes scrollback.
    scrollbackAnsi: info.modes.alternateScreen ? info.scrollbackAnsi : '',
    scrollbackLines:
      info.scrollbackLines ?? Math.max(0, countAnsiRows(info.scrollbackAnsi) - info.rows),
    ...(live.frameRestoreAnsi ? { frameRestoreAnsi: live.frameRestoreAnsi } : {}),
    ...(live.terminalOwner ? { terminalOwner: live.terminalOwner } : {}),
    ...(live.outputSequence !== undefined ? { outputSequence: live.outputSequence } : {})
  }
}

export async function boundSnapshot(
  snapshot: TerminalSnapshot,
  scrollbackRows: number
): Promise<TerminalSnapshot> {
  const emulator = await replayTerminalSnapshot(snapshot, { scrollbackRows })
  try {
    return {
      ...emulator.getSnapshot(),
      ...(snapshot.terminalOwner ? { terminalOwner: snapshot.terminalOwner } : {}),
      ...(snapshot.outputSequence !== undefined ? { outputSequence: snapshot.outputSequence } : {})
    }
  } finally {
    emulator.dispose()
  }
}

export async function replayPendingRecords(
  replay: ColdRestoreReplayWriter,
  records: readonly PendingOutputRecord[]
): Promise<boolean> {
  for (const record of records) {
    if (record.kind === 'output') {
      if (!(await replay.write(record.data))) {
        return false
      }
      continue
    }
    if (record.kind === 'resize') {
      if (!isValidTerminalHistorySize(record.cols, record.rows)) {
        return false
      }
      await replay.resize(record.cols, record.rows)
      continue
    }
    await replay.clearScrollback()
  }
  return true
}

function countAnsiRows(ansi: string): number {
  if (ansi.length === 0) {
    return 0
  }
  return ansi.split(/\r\n|\n|\r/).filter((row) => row.length > 0).length
}
