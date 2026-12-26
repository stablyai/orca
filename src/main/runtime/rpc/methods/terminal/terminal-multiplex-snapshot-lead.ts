import { TERMINAL_MULTIPLEX_PENDING_MAX_BYTES } from '../../../../../shared/terminal/stream/terminal-multiplex-flow-control'
import { terminalStreamByteLength } from '../../terminal/terminal-stream-byte-length'
import type { TerminalOutputMeta } from '../../terminal/terminal-output-frame-chunks'
import type { TerminalMultiplexConnection } from './terminal-multiplex-connection'
import { replaySnapshotCoveredQueries } from './terminal-multiplex-yielded-queries'
import { appendPendingMultiplexOutput, getOutputAfterSnapshotSeq } from './terminal-stream-replay'
import type { TerminalMultiplexStream, TerminalOutputChunk } from './terminal-stream-types'

// Bytes crossing between two local sockets; past this the numbering is suspect, and a repeat beats a loss.
const SNAPSHOT_LEAD_MAX_MS = 1_000

export type SnapshotLead = {
  seq: number
  escapeTail: string | undefined
  held: TerminalOutputChunk[]
  timer: ReturnType<typeof setTimeout>
}

/** The daemon answers snapshots on another socket than output, so one can cover bytes that arrive after it. */
export function armSnapshotLead(
  state: TerminalMultiplexConnection,
  stream: TerminalMultiplexStream,
  snapshotSeq: number | undefined,
  escapeTail: string | undefined
): void {
  if (snapshotSeq === undefined) {
    return
  }
  const lead = state.runtime.getProviderSnapshotLead(stream.ptyId, snapshotSeq)
  if (lead <= 0 || lead > TERMINAL_MULTIPLEX_PENDING_MAX_BYTES) {
    return
  }
  const timer = setTimeout(() => flushHeldOutput(stream), SNAPSHOT_LEAD_MAX_MS)
  timer.unref?.()
  stream.snapshotLead = { seq: snapshotSeq, escapeTail, held: [], timer }
}

/** Returns the output the snapshot does not cover, or null while the stream has yet to pass it. */
export function takeOutputPastSnapshotLead(
  state: TerminalMultiplexConnection,
  stream: TerminalMultiplexStream,
  data: string,
  meta: TerminalOutputMeta | undefined
): { data: string; meta?: TerminalOutputMeta } | null {
  const lead = stream.snapshotLead
  if (!lead) {
    return { data, meta }
  }
  if (typeof meta?.seq !== 'number' || typeof meta.rawLength !== 'number') {
    flushHeldOutput(stream)
    return { data, meta }
  }
  const chunk = { data, bytes: terminalStreamByteLength(data), meta }
  const startSeq = meta.seq - meta.rawLength
  // The second test keeps a query copied out of a gap that ended exactly at the snapshot.
  if (startSeq < lead.seq || meta.seq === lead.seq) {
    // Rewritten text has no offset to cut at, so the chunk that crosses the snapshot goes out whole.
    if (meta.seq > lead.seq && (meta.transformed || meta.rawLength !== data.length)) {
      flushHeldOutput(stream)
      return { data, meta }
    }
    lead.held.push(chunk)
    if (meta.seq < lead.seq) {
      return null
    }
  }
  disarmSnapshotLead(stream)
  replaySnapshotCoveredQueries(state, stream, lead.held, lead.seq, lead.escapeTail)
  return getOutputAfterSnapshotSeq(chunk, lead.seq)
}

/** Sends held output as live, with what is batched: the stream may never reach the snapshot to prove it covered. */
export function flushHeldOutput(stream: TerminalMultiplexStream): void {
  const held = disarmSnapshotLead(stream)
  for (const chunk of held) {
    if (stream.buffering) {
      appendPendingMultiplexOutput(stream, chunk.data, chunk.meta)
    } else {
      stream.outputBatcher.push(chunk.data, chunk.meta)
    }
  }
  stream.outputBatcher.flush()
}

function disarmSnapshotLead(stream: TerminalMultiplexStream): TerminalOutputChunk[] {
  const lead = stream.snapshotLead
  if (!lead) {
    return []
  }
  clearTimeout(lead.timer)
  stream.snapshotLead = undefined
  return lead.held
}
