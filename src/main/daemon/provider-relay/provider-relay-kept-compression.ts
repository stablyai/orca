import type { ProviderRelayRecord } from '../protocol/daemon-provider-relay-protocol'
import { lz4CompressBlock, lz4DecompressBlock } from '../sessions/checkpoint-lz4-block'

const COMPRESS_MIN_CHARS = 4096

export type StoredKeptRecord = {
  seq: number
  chars: number
  sid?: string
  line?: string
  compressed?: Uint8Array
  rawBytes?: number
}

/** Compresses large kept JSON-RPC lines in memory (6–10× smaller); decompressed only on reattach. */
export function commonPrefix(values: readonly string[]): string {
  let prefix = values[0] ?? ''
  for (const value of values) {
    while (!value.startsWith(prefix)) {
      prefix = prefix.slice(0, -1)
    }
  }
  return prefix
}

export function encodeStoredKeptRecord(
  record: ProviderRelayRecord,
  sid?: string
): StoredKeptRecord {
  const chars = record.line.length
  if (chars >= COMPRESS_MIN_CHARS) {
    const raw = Buffer.from(record.line, 'utf8')
    const compressed = lz4CompressBlock(raw)
    if (compressed.byteLength < raw.byteLength) {
      return {
        seq: record.seq,
        chars,
        ...(sid ? { sid } : {}),
        compressed,
        rawBytes: raw.byteLength
      }
    }
  }
  return {
    seq: record.seq,
    chars,
    ...(sid ? { sid } : {}),
    line: record.line
  }
}

export function decodeStoredKeptRecord(stored: StoredKeptRecord): ProviderRelayRecord {
  if (stored.line !== undefined) {
    return { seq: stored.seq, line: stored.line }
  }
  const raw = lz4DecompressBlock(stored.compressed!, stored.rawBytes!)
  return {
    seq: stored.seq,
    line: Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength).toString('utf8')
  }
}
