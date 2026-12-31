import { loadHeadlessEmulator } from '../../emulation/headless-emulator-loader'
import { ColdRestoreReplayWriter } from '../../history/restoration/cold-restore-replay-writer'
import { NORMAL_BUFFER_SEAM } from '../../history/restoration/normal-buffer-seam'
import type {
  DurableHistoryReplayEmulator,
  NormalBufferHead,
  NormalBufferRows
} from '../../history/restoration/durable-history-replay-emulator'
import { isValidTerminalHistorySize } from '../../history/restoration/terminal-history-dimensions'
import { historyDepthRows, isDeepHistory } from '../../history/restoration/terminal-history-depth'
import type { TerminalSnapshot } from '../../protocol/terminal-snapshot'

const MIN_DIFFERENT_ROWS = 3
const MISSING_OUTPUT_NOTE = '[Orca: some output may be missing here]'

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
  return found ?? findWholeOldAtLiveStart(old, live, screenStart)
}

/** Few or equal rows have no unique row to compare, but live that starts with all of them misses nothing. */
function findWholeOldAtLiveStart(
  old: readonly string[],
  live: readonly string[],
  screenStart: number
): [start: number, end: number] | null {
  const lastText = old.findLastIndex((row) => row.trim() !== '')
  let end = 0
  while (end <= lastText && end < live.length && old[end] === live[end]) {
    end++
  }
  return end > 0 &&
    (end > lastText || (screenStart > 0 && end >= Math.max(screenStart, MIN_DIFFERENT_ROWS)))
    ? [0, end]
    : null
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

/** Puts live behind the replayed older rows when output in between is missing, with a note between
 *  them unless they overlap: both stay complete, and rows that both hold are kept once where that is certain. `repeatsOldRows` is false when live
 *  is known to start after the missing output; `onlyIfRepeated` forgets older rows that live does not repeat. */
export async function joinLiveOnReplay(
  emulator: DurableHistoryReplayEmulator,
  replay: ColdRestoreReplayWriter,
  live: TerminalSnapshot,
  baseCwd: string | null | undefined,
  opts: { repeatsOldRows: boolean; onlyIfRepeated: boolean }
): Promise<TerminalSnapshot> {
  const depth = historyDepthRows()
  if (isDeepHistory(depth) && live.scrollbackLines >= depth) {
    return { ...live, cwd: live.cwd ?? baseCwd ?? null }
  }
  let repeated: [start: number, end: number] | null = null
  if (isValidTerminalHistorySize(live.cols, live.rows)) {
    // Rows can only be compared when both wrap at the same width.
    await replay.resize(live.cols, live.rows)
    await emulator.limitDeepHistory(replay.replayedBytes)
    if (opts.repeatsOldRows) {
      const { rows, screenStart } = emulator.readNormalBufferRows()
      repeated = findRepeatedRows(rows, (await readLiveRows(live)).rows, screenStart)
    }
  }
  if (!repeated && opts.onlyIfRepeated) {
    return { ...live, cwd: live.cwd ?? baseCwd ?? null }
  }
  const shownRows = emulator.countShownNormalBufferRows()
  const [start, end] = repeated ?? [shownRows, shownRows]
  const noteRows = repeated ? 0 : 1
  const excess = isDeepHistory(depth)
    ? shownRows - (end - start) + noteRows + live.scrollbackLines - depth
    : 0
  const dropped = excess > 0 ? emulator.dropOldestRows(excess) : 0
  const head = emulator.serializeNormalBufferWithout(
    Math.max(0, start - dropped),
    Math.max(0, end - dropped)
  )
  return {
    ...rebaseOnOlderRows(live, repeated ? head : withMissingOutputNote(head, live.cols)),
    cwd: live.cwd ?? baseCwd ?? null
  }
}

function withMissingOutputNote(head: NormalBufferHead, cols: number): NormalBufferHead {
  return head.rowCount === 0
    ? head
    : {
        ...head,
        rowCount: head.rowCount + 1,
        continuesWrappedLine: false,
        // One row at any width.
        ansi: `${head.ansi}${NORMAL_BUFFER_SEAM}\r\n${MISSING_OUTPUT_NOTE.slice(0, cols)}`
      }
}

/** For output replayed right behind the older rows although some in between is missing. */
export async function writeMissingOutputNote(
  emulator: DurableHistoryReplayEmulator,
  replay: ColdRestoreReplayWriter,
  cols: number
): Promise<boolean> {
  if (emulator.countShownNormalBufferRows() === 0) {
    return true
  }
  const inAlternate = emulator.isAlternateScreen
  if (!(await replay.write(`${inAlternate ? '\x1b[?1049l' : ''}${NORMAL_BUFFER_SEAM}`))) {
    return false
  }
  const note = `${emulator.belowShownNormalBufferRows()}${MISSING_OUTPUT_NOTE.slice(0, cols)}\r\n`
  return await replay.write(`${note}${inAlternate ? '\x1b[?1049h' : ''}`)
}

export async function readLiveRows(live: TerminalSnapshot): Promise<NormalBufferRows> {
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
        return { rows: [], screenStart: 0, oldestLineRows: 0 }
      }
    }
    return emulator.readNormalBufferRows()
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
