import type { PendingOutputRecord } from '../../protocol/daemon-rpc-contract'
import { TERMINAL_HISTORY_LOG_MAX_BYTES } from './terminal-history-file-limits'

// Length-prefixed frames let recovery stop at a torn append while retaining complete records.

const LOG_MAGIC = 'OCKL'
const LOG_FORMAT_VERSION = 1
export const LOG_HEADER_BYTES = 9

const FRAME_BATCH = 0x01
const FRAME_OUTPUT = 0x02
const FRAME_RESIZE = 0x03
const FRAME_CLEAR = 0x04

// On Bun, writing unpaired surrogates directly costs more than copying encoded bytes.
const WRITE_OUTPUT_DIRECTLY = !('bun' in process.versions)

type TerminalHistoryLogBatch = {
  seq: number
  records: PendingOutputRecord[]
}

export type TerminalHistoryLogContents = {
  generation: number
  batches: TerminalHistoryLogBatch[]
  /** A torn final frame leaves the complete prefix safe to replay. */
  truncatedTail: boolean
  /** The batch that lost its end to the cut. */
  cutBatchSeq?: number
  /** What follows the complete prefix is the start of a record, as an append that stopped halfway leaves it. */
  endsInRecordStart?: boolean
}

export function encodeLogHeader(generation: number): Buffer {
  const header = Buffer.alloc(LOG_HEADER_BYTES)
  header.write(LOG_MAGIC, 0, 'ascii')
  header.writeUInt8(LOG_FORMAT_VERSION, 4)
  header.writeUInt32LE(generation >>> 0, 5)
  return header
}

/** Return the generation, or null for an incomplete or unsupported header. */
export function decodeLogHeader(buffer: Buffer): number | null {
  if (buffer.length < LOG_HEADER_BYTES) {
    return null
  }
  if (buffer.toString('ascii', 0, 4) !== LOG_MAGIC) {
    return null
  }
  if (buffer.readUInt8(4) !== LOG_FORMAT_VERSION) {
    return null
  }
  return buffer.readUInt32LE(5)
}

export function encodeLogBatch(seq: number, records: PendingOutputRecord[]): Buffer {
  let byteLength = 9
  const outputPayloads: (string | Buffer)[] = []
  for (const record of records) {
    if (record.kind === 'output') {
      const data = record.data
      const payload =
        WRITE_OUTPUT_DIRECTLY && typeof data === 'string' ? data : Buffer.from(data, 'utf8')
      outputPayloads.push(payload)
      byteLength += 5 + (typeof payload === 'string' ? Buffer.byteLength(payload) : payload.length)
    } else {
      byteLength += record.kind === 'resize' ? 9 : 5
    }
  }
  const batch = Buffer.allocUnsafe(byteLength)
  batch.writeUInt8(FRAME_BATCH, 0)
  batch.writeUInt32LE(4, 1)
  batch.writeUInt32LE(seq >>> 0, 5)
  let offset = 9
  let outputIndex = 0
  for (const record of records) {
    if (record.kind === 'output') {
      batch.writeUInt8(FRAME_OUTPUT, offset)
      const payload = outputPayloads[outputIndex++]
      const length =
        typeof payload === 'string'
          ? batch.write(payload, offset + 5)
          : payload.copy(batch, offset + 5)
      batch.writeUInt32LE(length, offset + 1)
      offset += 5 + length
    } else if (record.kind === 'resize') {
      batch.writeUInt8(FRAME_RESIZE, offset)
      batch.writeUInt32LE(4, offset + 1)
      batch.writeUInt16LE(clampU16(record.cols), offset + 5)
      batch.writeUInt16LE(clampU16(record.rows), offset + 7)
      offset += 9
    } else {
      batch.writeUInt8(FRAME_CLEAR, offset)
      batch.writeUInt32LE(0, offset + 1)
      offset += 5
    }
  }
  return batch
}

/** What an append that stopped halfway left after the complete prefix. */
type CutTail = { batchSeq: number | undefined; startsRecord: boolean }

/** The frame at `offset` if it runs past the end of the log. */
function readCutTail(
  buffer: Buffer,
  offset: number,
  openBatchSeq: number | undefined
): CutTail | undefined {
  const kind = buffer.readUInt8(offset)
  const batchSeq = kind === FRAME_BATCH ? undefined : openBatchSeq
  if (offset + 5 > buffer.length) {
    return { batchSeq, startsRecord: isFrameKind(kind) }
  }
  const payloadLength = buffer.readUInt32LE(offset + 1)
  if (offset + 5 + payloadLength <= buffer.length) {
    return undefined
  }
  const startsRecord =
    kind === FRAME_OUTPUT
      ? payloadLength <= TERMINAL_HISTORY_LOG_MAX_BYTES
      : (kind === FRAME_BATCH || kind === FRAME_RESIZE) && payloadLength === 4
  return { batchSeq, startsRecord }
}

function decodeRecord(
  buffer: Buffer,
  kind: number,
  start: number,
  end: number
): PendingOutputRecord | null {
  if (kind === FRAME_OUTPUT) {
    return { kind: 'output', data: buffer.toString('utf8', start, end) }
  }
  if (kind === FRAME_RESIZE && end - start === 4) {
    return {
      kind: 'resize',
      cols: buffer.readUInt16LE(start),
      rows: buffer.readUInt16LE(start + 2)
    }
  }
  return kind === FRAME_CLEAR && end === start ? { kind: 'clear' } : null
}

/** Reject malformed logs and sequence gaps; replaying across missing bytes would corrupt recovery. */
export function decodeTerminalHistoryLog(buffer: Buffer): TerminalHistoryLogContents | null {
  const generation = decodeLogHeader(buffer)
  if (generation === null) {
    return null
  }

  const batches: TerminalHistoryLogBatch[] = []
  let current: TerminalHistoryLogBatch | null = null
  let offset = LOG_HEADER_BYTES
  let cut: CutTail | undefined

  while (offset < buffer.length) {
    cut = readCutTail(buffer, offset, current?.seq)
    if (cut) {
      break
    }
    const kind = buffer.readUInt8(offset)
    const payloadStart = offset + 5
    const payloadEnd = payloadStart + buffer.readUInt32LE(offset + 1)
    if (kind === FRAME_BATCH) {
      if (payloadEnd - payloadStart !== 4) {
        return null
      }
      const seq = buffer.readUInt32LE(payloadStart)
      if (current && seq !== current.seq + 1) {
        return null
      }
      current = { seq, records: [] }
      batches.push(current)
    } else if (!current) {
      // Records without a preceding batch cannot be attributed safely.
      return null
    } else {
      const record = decodeRecord(buffer, kind, payloadStart, payloadEnd)
      if (!record) {
        return null
      }
      current.records.push(record)
    }
    offset = payloadEnd
  }

  // No append writes a batch without records.
  if (!cut && current?.records.length === 0) {
    cut = { batchSeq: current.seq, startsRecord: true }
  }

  return {
    generation,
    batches,
    truncatedTail: cut !== undefined,
    ...(cut?.batchSeq ? { cutBatchSeq: cut.batchSeq } : {}),
    ...(cut?.startsRecord ? { endsInRecordStart: true } : {})
  }
}

function isFrameKind(kind: number): boolean {
  return kind >= FRAME_BATCH && kind <= FRAME_CLEAR
}

function clampU16(value: number): number {
  return Math.max(0, Math.min(0xffff, Math.floor(value)))
}
