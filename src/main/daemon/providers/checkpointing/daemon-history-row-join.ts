import { loadHeadlessEmulator } from '../../emulation/headless-emulator-loader'
import { ColdRestoreReplayWriter } from '../../history/restoration/cold-restore-replay-writer'
import { NORMAL_BUFFER_SEAM } from '../../history/restoration/normal-buffer-seam'
import type {
  DurableHistoryReplayEmulator,
  NormalBufferHead
} from '../../history/restoration/durable-history-replay-emulator'
import { isValidTerminalHistorySize } from '../../history/restoration/terminal-history-dimensions'
import { historyDepthRows, isDeepHistory } from '../../history/restoration/terminal-history-depth'
import type { TerminalSnapshot } from '../../protocol/terminal-snapshot'

const MIN_DIFFERENT_ROWS = 3

/**
 * The rows of `old` that `live` repeats, as [start, end); null without one clear place for them.
 * Each of them is in `live` too, so leaving them out loses no text even if the place is wrong.
 * Rows from `screenStart` on could still change after the save, so those may differ.
 */
export function findRepeatedRows(
  old: readonly string[],
  live: readonly string[],
  screenStart: number
): [start: number, end: number] | null {
  const oldIndexes = indexUniqueRows(old)
  const liveIndexes = indexUniqueRows(live)
  // Prompts and output of the same command match in many places; a row that exists once does not.
  const shifts = new Set<number>()
  for (const [row, index] of oldIndexes) {
    const liveIndex = liveIndexes.get(row)
    if (liveIndex !== undefined) {
      shifts.add(index - liveIndex)
    }
  }
  let found: [number, number] | null = null
  for (const shift of shifts) {
    const start = Math.max(shift, 0)
    let end = start
    while (end < old.length && end - shift < live.length && old[end] === live[end - shift]) {
      end++
    }
    // The row with the cursor was not complete yet.
    if (end === old.length - 1 && old[end] && live[end - shift]?.startsWith(old[end])) {
      end++
    }
    const matched = old.slice(start, end)
    if (
      end < screenStart ||
      new Set(matched.filter((row) => row.trim() !== '')).size < MIN_DIFFERENT_ROWS ||
      !matched.some((row) => oldIndexes.has(row) && liveIndexes.has(row))
    ) {
      continue
    }
    if (found) {
      return null
    }
    found = [start, end]
  }
  return found
}

function indexUniqueRows(rows: readonly string[]): Map<string, number> {
  const indexes = new Map<string, number>()
  const repeated = new Set<string>()
  rows.forEach((row, index) => {
    if (row.trim() === '' || repeated.has(row)) {
      return
    }
    if (indexes.delete(row)) {
      repeated.add(row)
    } else {
      indexes.set(row, index)
    }
  })
  return indexes
}

/** Puts live behind the replayed older rows when output in between is missing: both stay complete,
 *  and rows that both hold are kept once where that is certain. `repeatsOldRows` is false when live
 *  is known to start after the missing output. */
export async function joinLiveOnReplay(
  emulator: DurableHistoryReplayEmulator,
  replay: ColdRestoreReplayWriter,
  live: TerminalSnapshot,
  baseCwd: string | null | undefined,
  repeatsOldRows: boolean
): Promise<TerminalSnapshot> {
  const depth = historyDepthRows()
  if (isDeepHistory(depth) && live.scrollbackLines >= depth) {
    return { ...live, cwd: live.cwd ?? baseCwd ?? null }
  }
  let head: NormalBufferHead | null = null
  if (isValidTerminalHistorySize(live.cols, live.rows)) {
    // Rows can only be compared when both wrap at the same width.
    await replay.resize(live.cols, live.rows)
    await emulator.limitDeepHistory(replay.replayedBytes)
    let olderRows = emulator.normalRowCount
    let repeated: [start: number, end: number] | null = null
    if (repeatsOldRows) {
      const { rows, screenStart } = emulator.readNormalBufferRows()
      repeated = findRepeatedRows(rows, await readLiveRows(live), screenStart)
      olderRows = repeated ? rows.length - (repeated[1] - repeated[0]) : olderRows
    }
    const excess = isDeepHistory(depth) ? olderRows + live.scrollbackLines - depth : 0
    const dropped = excess > 0 ? emulator.dropOldestRows(excess) : 0
    if (repeated) {
      const [start, end] = repeated.map((row) => Math.max(0, row - dropped))
      head = emulator.serializeNormalBufferWithout(start, end)
    }
  }
  return {
    ...rebaseOnOlderRows(live, head ?? emulator.serializeNormalBufferHead(0)),
    cwd: live.cwd ?? baseCwd ?? null
  }
}

export async function readLiveRows(live: TerminalSnapshot): Promise<string[]> {
  const { DurableHistoryReplayEmulator } = await loadHeadlessEmulator()
  const emulator = new DurableHistoryReplayEmulator({
    cols: live.cols,
    rows: live.rows,
    scrollback: live.scrollbackLines
  })
  try {
    const replay = new ColdRestoreReplayWriter(emulator)
    for (const segment of restoreSegments(live)) {
      if (!(await replay.write(segment))) {
        return []
      }
    }
    return emulator.readNormalBufferRows().rows
  } finally {
    emulator.dispose()
  }
}

export function restoreSegments(
  restoreInfo: Pick<
    TerminalSnapshot,
    'modes' | 'scrollbackAnsi' | 'rehydrateSequences' | 'snapshotAnsi' | 'pendingEscapeTailAnsi'
  >
): string[] {
  return [
    // Normal-screen snapshotAnsi already includes scrollback.
    restoreInfo.modes.alternateScreen ? restoreInfo.scrollbackAnsi : '',
    restoreInfo.rehydrateSequences,
    restoreInfo.snapshotAnsi,
    restoreInfo.pendingEscapeTailAnsi ?? ''
  ]
}

export function rebaseOnOlderRows(
  live: TerminalSnapshot,
  head: NormalBufferHead
): TerminalSnapshot {
  if (head.rowCount === 0) {
    return live
  }
  // ECH clears the overlap without clearing its soft-wrap flag.
  const clearForLive = head.continuesWrappedLine
    ? `\r\x1b[${live.cols}X`
    : `${'\r\n'.repeat(live.rows)}\x1b[H`
  const prefix = `${head.ansi}${NORMAL_BUFFER_SEAM}${clearForLive}`
  const scrollbackLines = live.scrollbackLines + head.rowCount
  if (live.modes.alternateScreen) {
    // Alternate-screen links are unaffected by older normal-buffer rows.
    return { ...live, scrollbackAnsi: prefix + live.scrollbackAnsi, scrollbackLines }
  }
  return {
    ...live,
    snapshotAnsi: prefix + live.snapshotAnsi,
    oscLinks: [
      ...head.oscLinks,
      ...(live.oscLinks ?? []).map((link) => ({ ...link, row: link.row + head.rowCount }))
    ],
    scrollbackLines
  }
}
