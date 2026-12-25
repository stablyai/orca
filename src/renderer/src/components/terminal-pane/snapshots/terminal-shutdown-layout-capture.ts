import type { TerminalLayoutSnapshot } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { PtyTransport } from '../pty-transport/pty-transport-types'
import { flushTerminalOutput } from '@/lib/pane-manager/terminal-output/pane-terminal-output-scheduler'
import { mergeCapturedLeafState } from './merge-captured-leaf-state'
import { collectLeafIds } from '../../../../../shared/workspace-layout/terminal-topology/terminal-pane-layout-tree'
import { resolveTerminalLayoutActiveLeafId } from '@/lib/terminal/layout/terminal-layout-active-leaf'
import { TERMINAL_SCROLLBACK_SESSION_BUFFER_BYTE_LIMIT } from '../../../../../shared/terminal/replay/terminal-scrollback-limits'
import { serializeWithAbsoluteCursor } from '../../../../../shared/terminal/replay/terminal-serialize-absolute-cursor'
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
  }

type ShutdownPane = {
  id: number
  leafId: string
  terminal: ShutdownTerminal
  serializeAddon: Parameters<typeof serializeWithAbsoluteCursor>[0]
}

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
  /** Re-read after a yielding serialize so a concurrent layout write is the merge prior. */
  readExistingLayout?: () => TerminalLayoutSnapshot | undefined
  captureBuffers?: boolean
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

function fitsSessionScrollbackByteLimit(serialized: string): boolean {
  return isUtf8ByteLengthWithinLimit(serialized, MAX_BUFFER_BYTES)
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
  const serializeTail = (rows: number): string =>
    serializeWithAbsoluteCursor(
      pane.serializeAddon,
      terminal,
      { scrollback: rows },
      null,
      SAVED_LAYOUT_CURSOR_OPTIONS
    )
  const estimateRows = (rows: number, bytes: number, targetBytes: number): number =>
    Math.floor(((rows + viewportRows) * targetBytes) / Math.max(bytes, 1)) - viewportRows

  const seeded = maxRows > SCROLLBACK_SEED_MIN_ROWS
  const first = serializeTail(seeded ? SCROLLBACK_SEED_ROWS : scrollback)
  const firstFits = fitsSessionScrollbackByteLimit(first)
  if (!seeded && firstFits) {
    return first
  }
  let best: string | null = null
  let fitRows = 0
  let fitBytes = 0
  // No over anchor means a fitting seed is still growing toward the whole buffer.
  let overRows: number | null = null
  let overBytes = 0
  let consecutiveOvers = 0
  if (firstFits) {
    best = first
    fitRows = SCROLLBACK_SEED_ROWS
    fitBytes = getUtf8ByteLength(first)
  } else {
    overRows = seeded ? SCROLLBACK_SEED_ROWS : maxRows
    overBytes = getUtf8ByteLength(first)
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
      fitRows = rows
      fitBytes = getUtf8ByteLength(attempt)
      consecutiveOvers = 0
      if (rows >= maxRows) {
        break
      }
    } else {
      overRows = rows
      overBytes = getUtf8ByteLength(attempt)
      consecutiveOvers += 1
    }
  }
  if (best === null && maxRows > 0) {
    // Keep a fitting viewport when even one scrollback row exceeds the cap (including scrollback <= 1).
    const viewportOnly = serializeTail(0)
    if (fitsSessionScrollbackByteLimit(viewportOnly)) {
      return viewportOnly
    }
  }
  return best ?? ''
}

function serializeShutdownPaneScrollback(pane: ShutdownPane): string | undefined {
  try {
    // Drain throttled output before capture so hidden/nonfocused panes retain queued bytes.
    flushTerminalOutput(pane.terminal)
    const scrollback = pane.terminal.options?.scrollback ?? 10_000
    // Absolute cursor restore avoids SerializeAddon’s one-column-short relative restore after wrap-pending rows.
    let serialized = serializeWithAbsoluteCursor(pane.serializeAddon, pane.terminal, {
      scrollback
    })
    // Cap persisted SSH sleep history by UTF-8 bytes so non-ASCII cannot bypass the limit.
    if (!fitsSessionScrollbackByteLimit(serialized) && scrollback > 1) {
      serialized = serializeWithinSessionScrollbackByteLimit(pane, serialized, scrollback)
    }
    return serialized.length > 0 ? serialized : undefined
  } catch {
    // Serialization failure for one pane should not block others.
    return undefined
  }
}

  if (captureBuffers) {
    for (const pane of panes) {
      try {
        // Drain throttled output before capture so hidden/nonfocused panes retain queued bytes.
        flushTerminalOutput(pane.terminal)
        const leafId = pane.leafId
        // Cap persisted SSH sleep history by UTF-8 bytes so non-ASCII cannot bypass the limit.
        const serialized = serializeWithinSessionScrollbackByteLimit(
          pane,
          pane.terminal.options.scrollback ?? 10_000
        )
        if (serialized.length > 0) {
          buffers[leafId] = serialized
        }
      } catch {
        // Serialization failure for one pane should not block others.
      }
    }
  }
  return buffers
}

async function captureMountedPaneBuffersYielding(
  manager: ShutdownPaneManager,
  panes: readonly ShutdownPane[]
): Promise<Record<string, string>> {
  const buffers: Record<string, string> = {}
  for (let index = 0; index < panes.length; index += 1) {
    if (index > 0) {
      // One remote pane's serialize can take a frame; yield so a multi-pane park cannot freeze the UI.
      await yieldToEventLoop()
    }
    const pane = panes[index]
    if (!isShutdownPaneMounted(manager, pane)) {
      continue
    }
    const serialized = serializeShutdownPaneScrollback(pane)
    if (serialized !== undefined) {
      buffers[pane.leafId] = serialized
    }
  }
  return buffers
}

function assembleStoredShutdownLayout(
  {
    paneTransports,
    existingLayout,
    priorBuffersByLeafId = existingLayout.buffersByLeafId,
    captureBuffers = true,
    clearedScrollbackLeafIds
  }: CaptureTerminalShutdownLayoutArgs,
  panes: readonly ShutdownPane[],
  buffers: Record<string, string>,
  unionCapturedLeaves: boolean
): TerminalLayoutSnapshot {
  // Why the stored tree, not the mounted panes: reconciliation can leave a stored leaf unmounted.
  const currentLeafIds = new Set(collectLeafIds(existingLayout.root))
  if (unionCapturedLeaves) {
    // A pane may unmount after its serialize; dropping that leaf would throw away the only copy the yield just wrote.
    for (const leafId of Object.keys(buffers)) {
      currentLeafIds.add(leafId)
    }
  }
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
        fresh: omitClearedLeafState(buffers, clearedScrollbackLeafIds) ?? {},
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

export function captureTerminalShutdownLayout(
  args: CaptureTerminalShutdownLayoutArgs
): TerminalLayoutSnapshot {
  const panes = args.manager.getPanes()
  const buffers = args.captureBuffers === false ? {} : captureMountedPaneBuffers(panes)
  return assembleStoredShutdownLayout(args, panes, buffers, false)
}

/** Same stored-tree snapshot as `captureTerminalShutdownLayout`, yielding between panes so a park cannot monopolize a frame. */
export async function captureTerminalShutdownLayoutYielding(
  args: CaptureTerminalShutdownLayoutArgs
): Promise<TerminalLayoutSnapshot> {
  const panesAtStart = args.manager.getPanes()
  const buffers =
    args.captureBuffers === false
      ? {}
      : await captureMountedPaneBuffersYielding(args.manager, panesAtStart)
  let panesNow: ShutdownPane[]
  try {
    panesNow = args.manager.getPanes()
  } catch {
    panesNow = []
  }
  const reread = args.readExistingLayout?.()
  const nextArgs = reread
    ? {
        ...args,
        existingLayout: reread,
        priorBuffersByLeafId: reread.buffersByLeafId ?? args.priorBuffersByLeafId
      }
    : args
  return assembleStoredShutdownLayout(nextArgs, panesNow, buffers, true)
}
