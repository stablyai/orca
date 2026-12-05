import { closeSync, createReadStream, openSync, readSync } from 'node:fs'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { extractString } from '../../../../shared/text/trimmed-string'
import { parseJsonObject } from '../../../ai-vault/parsing/session-json-object'
import { asRecord } from '../../../ai-vault/parsing/session-record-fields'
import { readCodexNonUserOrigin } from '../../../ai-vault/scanners/codex/session-scanner-codex-non-user-origin'
import {
  readZstdTranscriptSlice,
  zstdTranscriptStream
} from '../../../native-chat/transcript-streaming/transcript-zstd-decompression'

export const ROLLOUT_HEADER_BYTES = 4096
// Sweep's readLastArchivedRolloutCwd rejects .zst files above 64 MiB unpacked.
export const MAX_ZST_UNPACKED_BYTES = 64n * 1024n * 1024n
const ZSTD_MAGIC = 0xfd2fb528

function parseHeaderCwd(text: string, eof: boolean): string | null {
  const lines = text.split(/\r?\n/)
  let sawMeta = false
  let cwd: string | null = null
  for (let i = 0, n = eof ? lines.length : lines.length - 1; i < n; i += 1) {
    const record = parseJsonObject(lines[i].trim())
    const payload = asRecord(record?.payload)
    if (!record || !payload) {
      continue
    }
    const found = extractString(payload.cwd)
    if (record.type === 'session_meta' && !sawMeta) {
      if (readCodexNonUserOrigin(payload)) {
        return null
      }
      sawMeta = true
      if (found) {
        return parseWslUncPath(found) ? null : found
      }
    } else if (record.type === 'turn_context' && found && !parseWslUncPath(found)) {
      cwd = found
    }
  }
  return cwd
}

function readPrefix(path: string, buf: Buffer, max: number): number {
  const fd = openSync(path, 'r')
  try {
    return readSync(fd, buf, 0, max, 0)
  } finally {
    closeSync(fd)
  }
}

/** RFC 8878 §3.1.1.1 Frame_Content_Size from the first 18 bytes; null if absent or invalid. */
export function readZstdFrameContentSize(path: string, buf: Buffer): bigint | null {
  try {
    const n = readPrefix(path, buf, 18)
    if (n < 6 || buf.readUInt32LE(0) !== ZSTD_MAGIC) {
      return null
    }
    const fhd = buf[4]
    const fcsFlag = fhd >> 6
    const single = (fhd >> 5) & 1
    const offset = 5 + (single ? 0 : 1) + [0, 1, 2, 4][fhd & 3]
    if (fcsFlag === 0) {
      return single && n >= offset + 1 ? BigInt(buf[offset]) : null
    }
    if (fcsFlag === 1) {
      return n >= offset + 2 ? BigInt(buf.readUInt16LE(offset) + 256) : null
    }
    if (fcsFlag === 2) {
      return n >= offset + 4 ? BigInt(buf.readUInt32LE(offset)) : null
    }
    return n >= offset + 8 ? buf.readBigUInt64LE(offset) : null
  } catch {
    return null
  }
}

export function readRolloutHeaderCwd(
  path: string,
  compressed: boolean,
  buf: Buffer
): string | null | Promise<string | null> {
  if (!compressed) {
    try {
      const n = readPrefix(path, buf, ROLLOUT_HEADER_BYTES)
      return parseHeaderCwd(buf.toString('utf8', 0, n), n < ROLLOUT_HEADER_BYTES)
    } catch {
      return null
    }
  }
  const raw = createReadStream(path, { highWaterMark: 16 * 1024 })
  const unpacked = zstdTranscriptStream(raw)
  return readZstdTranscriptSlice(unpacked, ROLLOUT_HEADER_BYTES)
    .then((head) => parseHeaderCwd(head.toString('utf8'), head.length < ROLLOUT_HEADER_BYTES))
    .catch(() => null)
    .finally(() => {
      unpacked.destroy()
      raw.destroy()
    })
}
