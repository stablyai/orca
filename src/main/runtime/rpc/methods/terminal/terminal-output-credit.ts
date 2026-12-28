import {
  extractPartialEscapeTail,
  MAX_PARTIAL_ESCAPE_TAIL_LENGTH
} from '#shared/terminal/protocol/escape/terminal-partial-escape-tail'
import {
  TERMINAL_MULTIPLEX_ACK_BATCH_BYTES,
  TERMINAL_MULTIPLEX_PENDING_MAX_BYTES
} from '../../../../../shared/terminal/stream/terminal-multiplex-flow-control'
import {
  EMPTY_TERMINAL_REPLY_QUERY_SCAN_STATE,
  scanTerminalReplyQuerySequences
} from '../../../../../shared/terminal/protocol/queries/terminal-reply-query-scan'
import type { TerminalOutputMeta } from '../../terminal/terminal-output-frame-chunks'
import { terminalStreamByteLength } from '../../terminal/terminal-stream-byte-length'
import { getOutputAfterSnapshotSeq } from './terminal-stream-replay'
import type { TerminalRecoveryPoint } from './terminal-subscribe-recovery-snapshot'
import type { TerminalOutputChunk } from './terminal-stream-types'

export const TERMINAL_QUERY_REPLAY_MAX_CHARS = 16 * 1024
// Fixed, in code units: the client counts decoded text. The multiplex's 2 MiB max queued ~2 s on an 8 Mbit/s relay.
const OUTPUT_CREDIT_WINDOW_UNITS = 512 * 1024

type PendingEscape = { seq: number; data: string; tail: string }
type HeldOutput = TerminalOutputChunk & { replayedQueries?: true }

export type TerminalOutputCredit = {
  deliver: (data: string, meta?: TerminalOutputMeta) => void
  /** Units are UTF-16 code units of Output text the client has parsed since its previous ack. */
  acknowledge: (units: number) => void
  /** A snapshot just sent shows this held output already; drop it instead of replaying it. */
  dropOutputCoveredBySnapshot: (snapshotSeq: number) => void
  /** A snapshot of unknown seq was sent; a recovery replaces held output it may already show. */
  recoverHeldOutput: () => void
  /** Before the final flush. A PTY exit sends held output and later deliveries at once, since no ack or
   * recovery can follow; any other close drops them so the flush can't start a recovery. */
  close: (release: { ptyExited: boolean }) => void
  dispose: () => void
}

// A recovery cut can cross multiple held writes. Require the original bytes at the snapshot sequence.
function coveredEscapeTail(
  covered: TerminalOutputChunk[],
  seq: number,
  snapshotTail: string,
  pending: string
): string {
  // Snapshots normalize C1 openers to ESC pairs, or omit them when they start in ground.
  const c1 = pending[0] === '\x90' || pending[0] === '\x9b' || pending[0] === '\x9d'
  const normalized = c1
    ? `\x1b${String.fromCharCode(pending.charCodeAt(0) - 0x40)}${pending.slice(1)}`
    : ''
  const tail = snapshotTail || normalized
  if (
    !tail ||
    tail.length > MAX_PARTIAL_ESCAPE_TAIL_LENGTH ||
    extractPartialEscapeTail(tail) !== tail ||
    // oxlint-disable-next-line no-control-regex -- xterm collects BEL as data inside a DCS query.
    (/[^\x20-\x7e]/.test(tail.slice(1)) && !/^\x1bP[$+]q[\x07\x20-\x7e]*$/.test(tail))
  ) {
    return ''
  }
  const raw = tail === normalized ? pending : tail
  let remaining = raw.length
  for (let i = covered.length - 1; i >= 0 && remaining > 0; i--) {
    const { data, meta } = covered[i]!
    if (meta?.seq !== seq || meta.transformed || meta.rawLength !== data.length) {
      return ''
    }
    const offset = Math.max(0, remaining - data.length)
    if (!data.endsWith(raw.slice(offset, remaining))) {
      return ''
    }
    remaining = offset
    seq -= data.length
  }
  return remaining === 0 ? raw : ''
}

// Keep the prefix and continuation in one span so another snapshot can trim both.
function restorePendingEscape(chunk: TerminalOutputChunk, pending: PendingEscape): void {
  const { data, meta } = chunk
  if (
    data.length > 0 &&
    !meta?.transformed &&
    meta?.rawLength === data.length &&
    meta.seq === pending.seq + data.length
  ) {
    chunk.data = pending.data + data
    chunk.bytes += terminalStreamByteLength(pending.data)
    chunk.meta = { ...meta, rawLength: chunk.data.length }
  }
}

/** Bounds Output a client has not parsed yet. Held output past the pending budget is replaced by
 * one current-screen snapshot once the link drains, so a client skips stale output after Ctrl-C. */
export function createTerminalOutputCredit(options: {
  send: (data: string, meta?: TerminalOutputMeta) => void
  sendRecoverySnapshot: () => Promise<TerminalRecoveryPoint | undefined>
}): TerminalOutputCredit {
  let inFlightUnits = 0
  let held: HeldOutput[] = []
  let heldBytes = 0
  let overflowed = false
  let recovering = false
  let draining = false
  let disposed = false
  // Snapshots omit control sequences; replay dropped queries so a waiting TUI still gets its reply.
  let droppedQueries = ''
  let droppedQueriesOverflowed = false
  let queryScanState = EMPTY_TERMINAL_REPLY_QUERY_SCAN_STATE
  let pendingEscape: PendingEscape | undefined

  const collectDroppedQueries = (chunks: HeldOutput[]): void => {
    for (const chunk of chunks) {
      if (droppedQueriesOverflowed) {
        return
      }
      if (chunk.replayedQueries) {
        // An unsent replay is always first. Preserve its order and budget across overlapping snapshots.
        droppedQueries = chunk.data
        continue
      }
      const seq = chunk.meta?.seq
      if (typeof seq !== 'number' || chunk.meta?.rawLength !== chunk.data.length) {
        queryScanState = EMPTY_TERMINAL_REPLY_QUERY_SCAN_STATE
        continue
      }
      const scan = scanTerminalReplyQuerySequences(
        chunk.data,
        seq - chunk.data.length,
        queryScanState,
        { ascii: chunk.data.length === chunk.bytes }
      )
      queryScanState = scan.state
      for (const query of scan.queries) {
        if (droppedQueries.length + query.data.length > TERMINAL_QUERY_REPLAY_MAX_CHARS) {
          droppedQueriesOverflowed = true
          break
        }
        droppedQueries += query.data
      }
    }
  }

  const replayDroppedQueries = (): void => {
    if (droppedQueries) {
      const bytes = terminalStreamByteLength(droppedQueries)
      held.unshift({ data: droppedQueries, bytes, replayedQueries: true })
      heldBytes += bytes
    }
    droppedQueries = ''
    droppedQueriesOverflowed = false
    queryScanState = EMPTY_TERMINAL_REPLY_QUERY_SCAN_STATE
  }

  const fits = (units: number): boolean =>
    draining || inFlightUnits === 0 || inFlightUnits + units <= OUTPUT_CREDIT_WINDOW_UNITS

  const trimToBudget = (): void => {
    let dropCount = 0
    while (heldBytes > TERMINAL_MULTIPLEX_PENDING_MAX_BYTES && dropCount < held.length) {
      heldBytes -= held[dropCount]!.bytes
      dropCount += 1
    }
    if (dropCount > 0) {
      collectDroppedQueries(held.splice(0, dropCount))
      overflowed = true
    }
  }

  const dropCovered = (snapshotSeq: number, escapeTail?: string): void => {
    const kept: HeldOutput[] = []
    const covered: HeldOutput[] = []
    for (const chunk of held) {
      const uncovered = chunk.replayedQueries ? null : getOutputAfterSnapshotSeq(chunk, snapshotSeq)
      if (uncovered === chunk) {
        kept.push(chunk)
      } else if (uncovered?.data) {
        const prefix = chunk.data.slice(0, chunk.data.length - uncovered.data.length)
        covered.push({
          data: prefix,
          bytes: 0,
          meta: { seq: snapshotSeq, rawLength: prefix.length }
        })
        kept.push({ ...uncovered, bytes: terminalStreamByteLength(uncovered.data) })
      } else {
        covered.push(chunk)
      }
    }
    collectDroppedQueries(covered)
    held = kept
    // A second image at the same cut may arrive before any more live bytes.
    if (pendingEscape?.seq !== snapshotSeq || pendingEscape.tail !== escapeTail) {
      pendingEscape = undefined
      if (escapeTail !== undefined) {
        const data = coveredEscapeTail(covered, snapshotSeq, escapeTail, queryScanState.pending)
        if (data) {
          pendingEscape = { seq: snapshotSeq, data, tail: escapeTail }
        }
      }
    }
    if (pendingEscape && held[0]) {
      restorePendingEscape(held[0], pendingEscape)
      pendingEscape = undefined
    }
    heldBytes = kept.reduce((total, chunk) => total + chunk.bytes, 0)
    replayDroppedQueries()
  }

  const recover = async (): Promise<void> => {
    recovering = true
    overflowed = false
    try {
      const snapshot = await options.sendRecoverySnapshot()
      if (disposed) {
        return
      }
      if (snapshot) {
        dropCovered(snapshot.seq, snapshot.escapeTail)
      } else {
        replayDroppedQueries()
      }
    } catch {
      // Keep streaming what is held; the next overflow tries again.
    } finally {
      recovering = false
      pump()
    }
  }

  const dispose = (): void => {
    disposed = true
    pendingEscape = undefined
    held = []
  }

  function pump(): void {
    if (disposed || (recovering && !draining)) {
      return
    }
    // A drain sends output past a gap too: no snapshot can follow an exit, and the tail holds the last lines.
    if (!overflowed || draining) {
      let sent = 0
      while (sent < held.length && fits(held[sent]!.data.length)) {
        const chunk = held[sent]!
        inFlightUnits += chunk.data.length
        heldBytes -= chunk.bytes
        sent += 1
        options.send(chunk.data, chunk.meta)
      }
      held.splice(0, sent)
    }
    // Trim after sending so output held across a recovery reaches the client before any new gap.
    trimToBudget()
    // Recover only once the link has drained, so a sustained flood cannot outrun the client with snapshots.
    if (overflowed && !draining && inFlightUnits <= TERMINAL_MULTIPLEX_ACK_BATCH_BYTES) {
      void recover()
    }
  }

  return {
    deliver(data, meta) {
      if (disposed) {
        return
      }
      if (!overflowed && !recovering && !pendingEscape && held.length === 0 && fits(data.length)) {
        inFlightUnits += data.length
        options.send(data, meta)
        return
      }
      const chunk = { data, meta, bytes: terminalStreamByteLength(data) }
      if (pendingEscape) {
        restorePendingEscape(chunk, pendingEscape)
        pendingEscape = undefined
      }
      held.push(chunk)
      heldBytes += chunk.bytes
      // During a recovery this returns early: held output follows its snapshot seq, and trimming it would open a new gap.
      pump()
    },
    acknowledge(units) {
      inFlightUnits -= Math.min(inFlightUnits, units)
      pump()
    },
    dropOutputCoveredBySnapshot(snapshotSeq) {
      if (disposed) {
        return
      }
      dropCovered(snapshotSeq)
      pump()
    },
    recoverHeldOutput() {
      pendingEscape = undefined
      if (disposed || held.length === 0) {
        return
      }
      overflowed = true
      pump()
    },
    close({ ptyExited }) {
      if (ptyExited) {
        draining = true
        pump()
      } else {
        dispose()
      }
    },
    dispose
  }
}
