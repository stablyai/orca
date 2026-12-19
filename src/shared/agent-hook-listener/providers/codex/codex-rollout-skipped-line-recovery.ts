import { scanFileRegionsBackwardAsync } from '../../reverse-file-region-scan'
import {
  record,
  TRANSCRIPT_LINE_MAX_BYTES,
  type JsonlCursorBytes,
  type JsonRecord
} from './codex-rollout-jsonl-format'

/** A line a capped read must not lose by skipping ahead: the newest skipped line holding `marker` that `accepts`. */
export type SkippedLineRecovery = { marker: string; accepts: (value: JsonRecord) => boolean }

const SKIPPED_SCAN_CHUNK_BYTES = 256 * 1024
// Why: bounds the async scan behind a capped read; evidence further back than this stays unrecovered.
const SKIPPED_SCAN_MAX_BYTES = 16 * 1024 * 1024

/** The newest line in the skipped range [from, start) that `recovery` keeps; undefined when a newer one is in the
 *  tail, none is found within the scan budget, or the scan fails. */
export async function findSkippedRecord(
  read: JsonlCursorBytes,
  { marker, accepts }: SkippedLineRecovery,
  keepReading: () => boolean
): Promise<JsonRecord | undefined> {
  const found = await scanFileRegionsBackwardAsync<{ record?: JsonRecord }>(
    read.filePath,
    {
      chunkBytes: SKIPPED_SCAN_CHUNK_BYTES,
      maxScanBytes: SKIPPED_SCAN_MAX_BYTES,
      floor: read.from
    },
    (region, regionPosition) => {
      let searchEnd = region.length
      while (searchEnd > 0) {
        const hit = region.lastIndexOf(marker, searchEnd - 1)
        if (hit === -1) {
          return undefined
        }
        const lineStart = region.lastIndexOf(0x0a, hit) + 1
        const newline = region.indexOf(0x0a, hit)
        const lineEnd = newline === -1 ? region.length : newline
        searchEnd = lineStart
        // A line ending before `from` was already consumed by the cursor; nothing older is skipped.
        if (regionPosition + lineEnd < read.from) {
          return {}
        }
        const value =
          lineEnd - lineStart > TRANSCRIPT_LINE_MAX_BYTES
            ? undefined
            : parseLine(region.subarray(lineStart, lineEnd))
        if (value && accepts(value)) {
          // The read drops its first line, so only a line starting after `start` is applied with the tail.
          return regionPosition + lineStart > read.start ? {} : { record: value }
        }
      }
      return undefined
    },
    keepReading
  )
  return found?.record
}

function parseLine(line: Buffer): JsonRecord | undefined {
  try {
    return record(JSON.parse(line.toString('utf8')))
  } catch {
    return undefined
  }
}
