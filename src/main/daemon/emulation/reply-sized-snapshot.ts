import type { Terminal } from '@xterm/headless'
import type { SerializeAddon } from '@xterm/addon-serialize'
import { NDJSON_MAX_LINE_BYTES } from '#shared/json-stream/main-process-ndjson-framer'
import type { TerminalSnapshot } from '../protocol/terminal-snapshot'
import { collectOscLinkRangesInRows } from './headless-osc-link-ranges'

export type ReplySnapshotOptions = {
  scrollbackRows?: number
  /** What else the same reply carries; read when the screen is. */
  besideBytes?: () => number
}

/** Leaves room for the reply's envelope. */
export const REPLY_MAX_BYTES = NDJSON_MAX_LINE_BYTES - 64 * 1024
// A deeper colored buffer can serialize to hundreds of MB, so its rows are measured first.
const READ_WHOLE_MAX_CELLS = 2_000_000
const ROWS_PER_STEP = 32
// What joining a step to the next one can add.
const STEP_SEAM_BYTES = 128

export const jsonBytes = (value: unknown): number => Buffer.byteLength(JSON.stringify(value))

export function replyRoom(opts: ReplySnapshotOptions): number {
  return REPLY_MAX_BYTES - (opts.besideBytes?.() ?? 0)
}

export function fitsReply(snapshot: TerminalSnapshot, maxBytes: number): boolean {
  let chars = snapshot.snapshotAnsi.length + snapshot.scrollbackAnsi.length
  for (const link of snapshot.oscLinks ?? []) {
    chars += link.uri.length + 80
  }
  // JSON spends at most 6 bytes per character, so ordinary screens are never encoded twice.
  return chars * 6 <= maxBytes - 64 * 1024 || jsonBytes(snapshot) <= maxBytes
}

/** Bytes the normal-buffer rows from `start` up to `end` take in a reply or a file. */
export function serializedRowBytes(
  terminal: Terminal,
  serializer: SerializeAddon,
  start: number,
  end: number
): number {
  return jsonBytes([
    serializer.serialize({
      range: { start, end: end - 1 },
      excludeAltBuffer: true,
      excludeModes: true
    }),
    collectOscLinkRangesInRows(terminal, terminal.buffer.normal, start, end)
  ])
}

function countNewestRowsWithin(
  terminal: Terminal,
  serializer: SerializeAddon,
  maxRows: number,
  maxBytes: number
): number {
  const buffer = terminal.buffer.normal
  const scrollback = buffer.length - terminal.rows
  let rows = 0
  let bytes = 0
  while (rows < maxRows) {
    const next = Math.min(maxRows, rows + ROWS_PER_STEP)
    const start = scrollback - next
    const end = scrollback - rows
    bytes += STEP_SEAM_BYTES + serializedRowBytes(terminal, serializer, start, end)
    if (bytes > maxBytes) {
      break
    }
    rows = next
  }
  return rows
}

/** Reads the screen without its oldest rows when one reply could not carry them all. */
export function readReplySizedSnapshot(
  terminal: Terminal,
  serializer: SerializeAddon,
  read: (scrollbackRows?: number) => TerminalSnapshot,
  opts: ReplySnapshotOptions
): TerminalSnapshot {
  const { scrollbackRows } = opts
  const maxBytes = replyRoom(opts)
  const scrollback = terminal.buffer.normal.length - terminal.rows
  const wanted = Math.min(scrollbackRows ?? scrollback, scrollback)
  if (wanted * terminal.cols <= READ_WHOLE_MAX_CELLS) {
    const whole = read(scrollbackRows)
    if (fitsReply(whole, maxBytes)) {
      return whole
    }
  }
  let rows = countNewestRowsWithin(terminal, serializer, wanted, maxBytes - jsonBytes(read(0)))
  // Saved history is joined above the rows this counts, so it must not count the dropped ones.
  const readRows = (): TerminalSnapshot =>
    rows === wanted ? read(scrollbackRows) : { ...read(rows), scrollbackLines: rows }
  let snapshot = readRows()
  // Links carry their row number, which is longer in the whole reply than in a step.
  while (rows > 0 && !fitsReply(snapshot, maxBytes)) {
    rows = Math.max(0, rows - ROWS_PER_STEP)
    snapshot = readRows()
  }
  return snapshot
}
