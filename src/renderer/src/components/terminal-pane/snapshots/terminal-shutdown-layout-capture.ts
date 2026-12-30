import type { TerminalLayoutSnapshot } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { yieldToEventLoop } from '../../../../../shared/concurrency/event-loop-yield'
import type { PtyTransport } from '../pty-transport/pty-transport-types'
import { flushTerminalOutput } from '@/lib/pane-manager/terminal-output/pane-terminal-output-scheduler'
import { mergeCapturedLeafState } from '@/lib/terminal/layout/merge-captured-leaf-state'
import { collectLeafIds } from '../../../../../shared/workspace-layout/terminal-topology/terminal-pane-layout-tree'
import { resolveTerminalLayoutActiveLeafId } from '@/lib/terminal/layout/terminal-layout-active-leaf'
import {
  MAX_RESTORE_TAIL_SEED_CHARS,
  TERMINAL_SCROLLBACK_SESSION_BUFFER_BYTE_LIMIT
} from '../../../../../shared/terminal/replay/terminal-scrollback-limits'
import { serializeWithAbsoluteCursor } from '../../../../../shared/terminal/replay/terminal-serialize-absolute-cursor'
import { PROCESS_BOUNDARY_GROUND } from '#shared/terminal/protocol/input-modes/terminal-mode-reset-profiles'
import { buildDefaultTabStopSequence } from '#shared/terminal/replay/terminal-tab-stop-restore'
import { TERMINAL_VIEWPORT_MAX_COLS } from '#shared/terminal/viewport/terminal-viewport'
import {
  getUtf8ByteLength,
  isUtf8ByteLengthWithinLimit
} from '../../../../../shared/text/utf8-byte-limits'

const MAX_BUFFER_BYTES = TERMINAL_SCROLLBACK_SESSION_BUFFER_BYTE_LIMIT
// Saved layouts replay as bare ANSI into a pane of any width, so they must not repaint cells or tab stops.
const SAVED_LAYOUT_CURSOR_OPTIONS = { replaysAtCaptureWidth: false, flattenOutput: true }

type ShutdownTerminal = Parameters<typeof flushTerminalOutput>[0] &
  Parameters<typeof serializeWithAbsoluteCursor>[1] & {
    options: { scrollback?: number }
    buffer: { normal: { length: number } }
    onWriteParsed: (listener: () => void) => { dispose: () => void }
  }

type ShutdownPane = {
  id: number
  leafId: string
  terminal: ShutdownTerminal
  serializeAddon: Parameters<typeof serializeWithAbsoluteCursor>[0]
}

export type SerializedPaneScrollback = ReadonlyMap<ShutdownTerminal, string>

type ShutdownPaneManager = {
  getPanes(): ShutdownPane[]
}

type CaptureTerminalShutdownLayoutArgs = {
  manager: ShutdownPaneManager
  paneTransports: ReadonlyMap<number, Pick<PtyTransport, 'getPtyId'>>
  /** The tab's stored layout; its structure is kept as is, never re-read from the DOM. */
  existingLayout: TerminalLayoutSnapshot
  /** Merge prior for buffers, resolved across both scrollback homes; defaults to the shared layout's. */
  priorBuffersByLeafId?: Record<string, string>
  captureBuffers?: boolean
  /** Scrollback already serialized by a park; panes missing from it are serialized here. */
  serializedScrollback?: SerializedPaneScrollback
  clearedScrollbackLeafIds?: ReadonlySet<string>
}

function omitClearedLeafState(
  record: Record<string, string> | undefined,
  clearedLeafIds: ReadonlySet<string> | undefined
): Record<string, string> | undefined {
  if (!record || !clearedLeafIds || clearedLeafIds.size === 0) {
    return record
  }
  const next = Object.fromEntries(
    Object.entries(record).filter(([leafId]) => !clearedLeafIds.has(leafId))
  )
  return Object.keys(next).length > 0 ? next : undefined
}

type ScrollbackCandidate = {
  ansi: string
  repaints?: { start: number; end: number; replacement: string; bounded: string }[]
}

// Cold restore appends mode and tab resets before the CLI cuts the seed to its character limit.
const MAX_SAVED_TAIL_CHARS =
  MAX_RESTORE_TAIL_SEED_CHARS -
  PROCESS_BOUNDARY_GROUND.length -
  buildDefaultTabStopSequence(TERMINAL_VIEWPORT_MAX_COLS).length

function fitsSessionScrollbackByteLimit(candidate: ScrollbackCandidate): boolean {
  return isUtf8ByteLengthWithinLimit(candidate.ansi, MAX_BUFFER_BYTES)
}

// Even a one-byte change can make the fit probes choose a shorter tail. Omit the repaint only after choosing the rows.
function savedScrollback(
  { ansi, repaints }: ScrollbackCandidate,
  terminal: ShutdownTerminal
): string {
  if (repaints) {
    const parts = []
    let offset = 0
    let growth = 0
    for (const { start, end, replacement, bounded } of repaints) {
      // Near the CLI limit keep the old margin budget even when the raw repaint was longer.
      const extra = Math.max(0, replacement.length - (end - start))
      const fits =
        ansi.length + growth + extra <= MAX_SAVED_TAIL_CHARS &&
        (extra === 0 || isUtf8ByteLengthWithinLimit(ansi, MAX_BUFFER_BYTES - growth - extra))
      if (!fits && bounded.length > end - start) {
        continue
      }
      growth += fits ? extra : 0
      parts.push(ansi.slice(offset, start), fits ? replacement : bounded)
      offset = end
    }
    if (offset > 0) {
      parts.push(ansi.slice(offset))
      return parts.join('')
    }
  }
  // V8 can keep the entire string tree when cursor restore is empty and join has only one nonempty part.
  return terminal.buffer.active.cursorX >= terminal.cols ? ` ${ansi}`.slice(1) : ansi
}

// Bound full-serialize probes because force-park pays their scrollback-sized cost synchronously per pane.
const MAX_SCROLLBACK_FIT_PROBES = 4
// Aim under the cap so mode and cursor bytes outside the row estimate still fit on the first probe.
const SCROLLBACK_FIT_TARGET_BYTES = Math.floor(MAX_BUFFER_BYTES * 0.97)
// A tail this close to the cap is kept; more probes would cost whole serializes for a few rows.
const SCROLLBACK_TIGHT_FIT_BYTES = Math.floor(MAX_BUFFER_BYTES * 0.9)
// Deep buffers start from a tail of this size, because a first pass over all rows usually exceeds the cap.
const SCROLLBACK_SEED_ROWS = 4096
const SCROLLBACK_SEED_MIN_ROWS = SCROLLBACK_SEED_ROWS * 4

/** The whole buffer when it fits the session byte cap, else the largest tail found in a few probes. */
function serializeWithinSessionScrollbackByteLimit(pane: ShutdownPane, scrollback: number): string {
  const terminal = pane.terminal
  const viewportRows = terminal.rows
  // The addon clamps to the rows present, so asking for more only repeats the same full serialize.
  const maxRows = Math.min(scrollback, Math.max(0, terminal.buffer.normal.length - viewportRows))
  // Absolute cursor restore avoids SerializeAddon’s one-column-short relative restore after wrap-pending rows.
  const serializeTail = (rows: number): ScrollbackCandidate => {
    const candidate: ScrollbackCandidate = { ansi: '' }
    const onWrap = (start: number, end: number, replacement: string, bounded: string): void => {
      candidate.repaints ??= []
      candidate.repaints.push({ start, end, replacement, bounded })
    }
    candidate.ansi = serializeWithAbsoluteCursor(
      pane.serializeAddon,
      terminal,
      { scrollback: rows, onNormalBufferWrap: onWrap, onAlternateBufferWrap: onWrap },
      null,
      SAVED_LAYOUT_CURSOR_OPTIONS
    )
    return candidate
  }
  const estimateRows = (rows: number, bytes: number, targetBytes: number): number =>
    Math.floor(((rows + viewportRows) * targetBytes) / Math.max(bytes, 1)) - viewportRows

  const seeded = maxRows > SCROLLBACK_SEED_MIN_ROWS
  const first = serializeTail(seeded ? SCROLLBACK_SEED_ROWS : scrollback)
  const firstFits = fitsSessionScrollbackByteLimit(first)
  if (!seeded && firstFits) {
    return savedScrollback(first, terminal)
  }
  let best: ScrollbackCandidate | null = null
  let fitRows = 0
  let fitBytes = 0
  // No over anchor means a fitting seed is still growing toward the whole buffer.
  let overRows: number | null = null
  let overBytes = 0
  let consecutiveOvers = 0
  if (firstFits) {
    best = first
    fitRows = SCROLLBACK_SEED_ROWS
    fitBytes = getUtf8ByteLength(first.ansi)
  } else {
    overRows = seeded ? SCROLLBACK_SEED_ROWS : maxRows
    overBytes = getUtf8ByteLength(first.ansi)
    consecutiveOvers = 1
  }
  let probes = 0
  let postFitProbes = 0
  for (;;) {
    let rows: number
    if (overRows === null) {
      if (fitBytes >= SCROLLBACK_TIGHT_FIT_BYTES) {
        // Older rows cost a byte or more each, so stop unless the rest could still fit whole.
        if (fitBytes + (maxRows - fitRows) > MAX_BUFFER_BYTES) {
          break
        }
        rows = maxRows
      } else if (estimateRows(fitRows, fitBytes, MAX_BUFFER_BYTES) >= maxRows) {
        rows = maxRows
      } else {
        const projected = estimateRows(fitRows, fitBytes, SCROLLBACK_FIT_TARGET_BYTES)
        // Doubling after the first step keeps sparse history above a dense tail from creeping.
        const grown =
          fitRows === SCROLLBACK_SEED_ROWS ? projected : Math.max(projected, fitRows * 2)
        rows = Math.min(Math.max(grown, fitRows + 1), maxRows)
      }
    } else {
      if (
        best !== null &&
        (fitBytes >= SCROLLBACK_TIGHT_FIT_BYTES ||
          (probes >= MAX_SCROLLBACK_FIT_PROBES && postFitProbes >= 1))
      ) {
        break
      }
      const midpoint = Math.floor((fitRows + overRows) / 2)
      const fromOver = estimateRows(overRows, overBytes, SCROLLBACK_FIT_TARGET_BYTES)
      let target: number
      if (best === null) {
        // Secant fits uniform density in one probe; the midpoint floor stops creeping on dense tails above sparse history.
        target = consecutiveOvers === 1 ? fromOver : Math.min(fromOver, midpoint)
      } else if (postFitProbes === 0 && probes >= MAX_SCROLLBACK_FIT_PROBES) {
        // One refinement from the dense-tail fit recovers retention after pre-fit halving undershot the cap.
        target = estimateRows(fitRows, fitBytes, SCROLLBACK_FIT_TARGET_BYTES)
      } else if (consecutiveOvers === 1 && fromOver > midpoint) {
        // A barely-over attempt is a closer anchor than a fit far below the cap.
        target = fromOver
      } else {
        target = Math.min(estimateRows(fitRows, fitBytes, SCROLLBACK_FIT_TARGET_BYTES), midpoint)
      }
      rows = Math.min(Math.max(target, fitRows + 1), overRows - 1)
      if (rows <= fitRows || rows >= overRows) {
        break
      }
      probes += 1
      if (best !== null) {
        postFitProbes += 1
      }
    }
    const attempt = serializeTail(rows)
    if (fitsSessionScrollbackByteLimit(attempt)) {
      best = attempt
      // UTF-8 needs at least one byte per code unit, so a tight fit after an overshoot needs no further scan.
      if (
        rows >= maxRows ||
        (overRows !== null && attempt.ansi.length >= SCROLLBACK_TIGHT_FIT_BYTES)
      ) {
        break
      }
      fitRows = rows
      fitBytes = getUtf8ByteLength(attempt.ansi)
      consecutiveOvers = 0
    } else {
      overRows = rows
      overBytes = getUtf8ByteLength(attempt.ansi)
      consecutiveOvers += 1
    }
  }
  if (best === null && maxRows > 0) {
    // Keep a fitting viewport when even one scrollback row exceeds the cap (including scrollback <= 1).
    const viewportOnly = serializeTail(0)
    if (fitsSessionScrollbackByteLimit(viewportOnly)) {
      return savedScrollback(viewportOnly, terminal)
    }
  }
  return best ? savedScrollback(best, terminal) : ''
}

function serializePaneScrollback(pane: ShutdownPane): string {
  try {
    // Drain throttled output before capture so hidden/nonfocused panes retain queued bytes.
    flushTerminalOutput(pane.terminal)
    // Cap persisted SSH sleep history by UTF-8 bytes so non-ASCII cannot bypass the limit.
    return serializeWithinSessionScrollbackByteLimit(
      pane,
      pane.terminal.options.scrollback ?? 10_000
    )
  } catch {
    // Serialization failure for one pane should not block others.
    return ''
  }
}

let previousPaneTask = Promise.resolve()

/** Serializes one pane per task across all parks, so terminal echo and input run between panes. A pane that parses output later leaves the result, so storing it serializes that pane again. */
export async function serializePanesInSeparateTasks(
  panes: readonly ShutdownPane[],
  signal: AbortSignal
): Promise<SerializedPaneScrollback> {
  const serialized = new Map<ShutdownTerminal, string>()
  for (const pane of panes) {
    previousPaneTask = previousPaneTask.then(yieldToEventLoop)
    await previousPaneTask
    if (signal.aborted) {
      break
    }
    serialized.set(pane.terminal, serializePaneScrollback(pane))
    const laterOutput = pane.terminal.onWriteParsed(() => {
      laterOutput.dispose()
      serialized.delete(pane.terminal)
    })
    signal.addEventListener('abort', () => laterOutput.dispose(), { once: true })
  }
  return serialized
}

export function captureTerminalShutdownLayout({
  manager,
  paneTransports,
  existingLayout,
  priorBuffersByLeafId = existingLayout.buffersByLeafId,
  captureBuffers = true,
  serializedScrollback,
  clearedScrollbackLeafIds
}: CaptureTerminalShutdownLayoutArgs): TerminalLayoutSnapshot {
  const panes = manager.getPanes()
  const buffers: Record<string, string> = {}

  if (captureBuffers) {
    for (const pane of panes) {
      const serialized = serializedScrollback?.get(pane.terminal) ?? serializePaneScrollback(pane)
      if (serialized.length > 0) {
        buffers[pane.leafId] = serialized
      }
    }
  }

  // Why the stored tree, not the mounted panes: reconciliation can leave a stored leaf unmounted.
  const currentLeafIds = new Set(collectLeafIds(existingLayout.root))
  const livePtyIdsByLeafId: Record<string, string> = {}
  const preservedPtyIdsByLeafId: Record<string, string> = {}
  const mountedLeafIds = new Set<string>(panes.map((p) => p.leafId))
  for (const leafId of currentLeafIds) {
    const priorPtyId = existingLayout.ptyIdsByLeafId?.[leafId]
    // Why: reconciliation inserts an unmounted leaf only while it still has its binding.
    if (!mountedLeafIds.has(leafId) && priorPtyId) {
      preservedPtyIdsByLeafId[leafId] = priorPtyId
    }
  }
  for (const pane of panes) {
    const transport = paneTransports.get(pane.id)
    const livePtyId = transport?.getPtyId() ?? null
    if (livePtyId) {
      livePtyIdsByLeafId[pane.leafId] = livePtyId
      continue
    }
    const priorPtyId = existingLayout.ptyIdsByLeafId?.[pane.leafId]
    if (transport && priorPtyId) {
      // Retain prior PTY IDs during post-remount attach gaps where transports exist but IDs are pending.
      preservedPtyIdsByLeafId[pane.leafId] = priorPtyId
    }
  }

  const mergedBuffers = captureBuffers
    ? mergeCapturedLeafState({
        prior: omitClearedLeafState(priorBuffersByLeafId, clearedScrollbackLeafIds),
        fresh: buffers,
        currentLeafIds
      })
    : {}
  const mergedScrollbackRefs = mergeCapturedLeafState({
    prior: omitClearedLeafState(existingLayout.scrollbackRefsByLeafId, clearedScrollbackLeafIds),
    fresh: {},
    currentLeafIds
  })
  const ptyIdsByLeafId = { ...preservedPtyIdsByLeafId, ...livePtyIdsByLeafId }
  const {
    buffersByLeafId: _buffers,
    scrollbackRefsByLeafId: _scrollbackRefs,
    ptyIdsByLeafId: _ptyIds,
    ...structure
  } = existingLayout
  return {
    ...structure,
    // Do not persist focus on exited/reconnecting cleared transports; only live attach gaps preserve prior PTY bindings.
    activeLeafId: resolveTerminalLayoutActiveLeafId({
      root: structure.root,
      activeLeafId: structure.activeLeafId,
      ptyIdsByLeafId
    }),
    ...(Object.keys(mergedBuffers).length > 0 ? { buffersByLeafId: mergedBuffers } : {}),
    ...(Object.keys(mergedScrollbackRefs).length > 0
      ? { scrollbackRefsByLeafId: mergedScrollbackRefs }
      : {}),
    ...(Object.keys(ptyIdsByLeafId).length > 0 ? { ptyIdsByLeafId } : {})
  }
}
