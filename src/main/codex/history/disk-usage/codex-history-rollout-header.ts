import { closeSync, createReadStream, openSync, readSync } from 'node:fs'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { extractString } from '../../../../shared/text/trimmed-string'
import { parseJsonObject } from '../../../ai-vault/parsing/session-json-object'
import { asRecord } from '../../../ai-vault/parsing/session-record-fields'
import { readCodexNonUserOrigin } from '../../../ai-vault/scanners/codex/session-scanner-codex-non-user-origin'
import { zstdTranscriptStream } from '../../../native-chat/transcript-streaming/transcript-zstd-decompression'

export const ROLLOUT_HEADER_BYTES = 4096
// Sweep's readLastArchivedRolloutCwd rejects .zst files above 64 MiB unpacked.
export const MAX_ZST_UNPACKED_BYTES = 64 * 1024 * 1024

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

export type ZstdRolloutProbe = { ok: boolean; cwd: string | null }

/**
 * Streams every frame of a `.zst` rollout in O(1) memory (keeping at most the 4 KB header),
 * rejecting multi-frame or streaming payloads that unpack past 64 MiB just like the sweep.
 */
export function probeZstdRollout(path: string, wantCwd: boolean): Promise<ZstdRolloutProbe> {
  return new Promise((resolve) => {
    const raw = createReadStream(path, { highWaterMark: 16 * 1024 })
    const unpacked = zstdTranscriptStream(raw)
    const headChunks: Buffer[] = []
    let headBytes = 0
    let totalBytes = 0
    let done = false
    const finish = (result: ZstdRolloutProbe): void => {
      if (done) {
        return
      }
      done = true
      unpacked.destroy()
      raw.destroy()
      resolve(result)
    }
    unpacked.on('data', (chunk: Buffer) => {
      totalBytes += chunk.length
      if (totalBytes > MAX_ZST_UNPACKED_BYTES) {
        finish({ ok: false, cwd: null })
        return
      }
      if (wantCwd && headBytes < ROLLOUT_HEADER_BYTES) {
        const take = chunk.subarray(0, ROLLOUT_HEADER_BYTES - headBytes)
        headChunks.push(take)
        headBytes += take.length
      }
    })
    unpacked.on('error', () => finish({ ok: false, cwd: null }))
    unpacked.on('end', () => {
      const cwd = wantCwd
        ? parseHeaderCwd(
            Buffer.concat(headChunks, headBytes).toString('utf8'),
            totalBytes < ROLLOUT_HEADER_BYTES
          )
        : null
      finish({ ok: true, cwd })
    })
  })
}

export function readPlainRolloutHeaderCwd(path: string, buf: Buffer): string | null {
  try {
    const fd = openSync(path, 'r')
    try {
      const n = readSync(fd, buf, 0, ROLLOUT_HEADER_BYTES, 0)
      return parseHeaderCwd(buf.toString('utf8', 0, n), n < ROLLOUT_HEADER_BYTES)
    } finally {
      closeSync(fd)
    }
  } catch {
    return null
  }
}
