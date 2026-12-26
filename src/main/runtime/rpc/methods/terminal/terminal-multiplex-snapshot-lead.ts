import { TERMINAL_MULTIPLEX_PENDING_MAX_BYTES } from '../../../../../shared/terminal/stream/terminal-multiplex-flow-control'
import { terminalStreamByteLength } from '../../terminal/terminal-stream-byte-length'
import type { TerminalOutputMeta } from '../../terminal/terminal-output-frame-chunks'
import type { TerminalMultiplexConnection } from './terminal-multiplex-connection'
import { extractCoveredEffects } from './terminal-snapshot-covered-effects'
import { appendPendingMultiplexOutput, getOutputAfterSnapshotSeq } from './terminal-stream-replay'
import type { TerminalMultiplexStream, TerminalOutputChunk } from './terminal-stream-types'

// Bytes crossing between two local sockets; past this the numbering is suspect, and a repeat beats a loss.
const SNAPSHOT_LEAD_MAX_MS = 1_000

export type SnapshotLead = {
  seq: number
  /** How much output was still on its way when the snapshot went out. */
  length: number
  /** The sequence the snapshot ends inside. */
  escapeTail: string
  /** The sequence the stream was inside when the snapshot went out. */
  arrivedEscapeTail: string
  held: TerminalOutputChunk[]
  timer: ReturnType<typeof setTimeout>
}

/** The daemon answers snapshots on another socket than output, so one can cover bytes that arrive after it. */
export function armSnapshotLead(
  state: TerminalMultiplexConnection,
  stream: TerminalMultiplexStream,
  snapshotSeq: number | undefined,
  escapeTail = ''
): void {
  if (snapshotSeq === undefined) {
    return
  }
  const length = state.runtime.getProviderSnapshotLead(stream.ptyId, snapshotSeq)
  if (length <= 0 || length > TERMINAL_MULTIPLEX_PENDING_MAX_BYTES) {
    return
  }
  const timer = setTimeout(() => flushHeldOutput(stream), SNAPSHOT_LEAD_MAX_MS)
  timer.unref?.()
  stream.snapshotLead = {
    seq: snapshotSeq,
    length,
    escapeTail,
    arrivedEscapeTail: state.runtime.parts.output.escapeTails.of(stream.ptyId),
    held: [],
    timer
  }
}

/** Returns the output the snapshot does not cover, or null while the stream has yet to pass it. */
export function takeOutputPastSnapshotLead(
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
  if (startSeq > lead.seq || (startSeq === lead.seq && meta.rawLength > 0)) {
    if (!sendCoveredEffects(stream, lead)) {
      flushHeldOutput(stream)
    }
    return { data, meta }
  }
  lead.held.push(chunk)
  if (meta.seq < lead.seq) {
    return null
  }
  // Rewritten text has no offset to cut at, so the chunk that crosses the snapshot goes out whole.
  const isUncuttable = meta.transformed || meta.rawLength !== data.length
  if ((meta.seq > lead.seq && isUncuttable) || !sendCoveredEffects(stream, lead)) {
    flushHeldOutput(stream)
    return null
  }
  return getOutputAfterSnapshotSeq(chunk, lead.seq)
}

/** Drops what the snapshot shows but still sends what it cannot carry, such as queries and bells. Returns false, sending nothing, when they cannot be told apart. */
function sendCoveredEffects(stream: TerminalMultiplexStream, lead: SnapshotLead): boolean {
  const covered = lead.held.map(({ data, meta }) =>
    meta?.seq !== undefined && meta.seq > lead.seq
      ? data.slice(0, data.length - (meta.seq - lead.seq))
      : data
  )
  const kept = extractCoveredEffects(lead.arrivedEscapeTail + covered.join(''))
  if (!kept) {
    return false
  }
  disarmSnapshotLead(stream)
  if (kept.effects || kept.cutSequence) {
    // CAN leaves the sequence the snapshot ends inside; the last part then opens it again.
    const data = `${lead.escapeTail && '\x18'}${kept.effects}${kept.cutSequence || lead.escapeTail}`
    stream.outputBatcher.push(data, { seq: lead.seq, rawLength: lead.length, transformed: true })
  }
  return true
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
