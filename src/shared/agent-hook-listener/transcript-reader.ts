import { closeSync, openSync, readSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { parseAgentHookJson } from './request-body'
import { CopilotReplyLineReader } from './providers/copilot/copilot-transcript-reply'
import { extractAssistantTextFromLine } from './transcript-entry-text'
import {
  REGULAR_FILE_OPEN_FLAGS,
  scanFileRegionsBackward,
  scanFileRegionsBackwardAsync
} from './reverse-file-region-scan'

export const TRANSCRIPT_CHUNK_BYTES = 64 * 1024
export const TRANSCRIPT_MAX_SCAN_BYTES = 4 * 1024 * 1024

/** Read origin evidence from the first record only; later user records cannot establish root ownership. */
export function readFirstTranscriptRecord(transcriptPath: string): unknown {
  try {
    // O_NONBLOCK prevents blocking on a FIFO; positioned readSync then fails immediately with ESPIPE.
    const fd = openSync(transcriptPath, REGULAR_FILE_OPEN_FLAGS)
    try {
      const chunks: Buffer[] = []
      let bytesRead = 0
      while (bytesRead < TRANSCRIPT_MAX_SCAN_BYTES) {
        const buffer = Buffer.alloc(
          Math.min(TRANSCRIPT_CHUNK_BYTES, TRANSCRIPT_MAX_SCAN_BYTES - bytesRead)
        )
        const count = readSync(fd, buffer, 0, buffer.length, bytesRead)
        if (count === 0) {
          return parseAgentHookJson(Buffer.concat(chunks).toString('utf8'))
        }
        bytesRead += count
        const chunk = buffer.subarray(0, count)
        if (chunk.includes(0)) {
          return undefined
        }
        const newline = chunk.indexOf(10)
        chunks.push(newline === -1 ? chunk : chunk.subarray(0, newline))
        if (newline !== -1) {
          return parseAgentHookJson(Buffer.concat(chunks).toString('utf8'))
        }
      }
    } finally {
      closeSync(fd)
    }
  } catch {
    // Missing, partial or unreadable origin is re-observed on the next ordinary hook.
  }
  return undefined
}

/** Async twin of readFirstTranscriptRecord for event-loop callers. */
export async function readFirstTranscriptRecordAsync(
  transcriptPath: string,
  keepReading: () => boolean = () => true
): Promise<unknown> {
  let handle: Awaited<ReturnType<typeof open>> | undefined
  try {
    handle = await open(transcriptPath, REGULAR_FILE_OPEN_FLAGS)
    if (!keepReading() || !(await handle.stat()).isFile()) {
      return undefined
    }
    const chunks: Buffer[] = []
    let bytesRead = 0
    while (bytesRead < TRANSCRIPT_MAX_SCAN_BYTES && keepReading()) {
      const buffer = Buffer.alloc(
        Math.min(TRANSCRIPT_CHUNK_BYTES, TRANSCRIPT_MAX_SCAN_BYTES - bytesRead)
      )
      const { bytesRead: count } = await handle.read(buffer, 0, buffer.length, bytesRead)
      if (count === 0) {
        return parseAgentHookJson(Buffer.concat(chunks).toString('utf8'))
      }
      bytesRead += count
      const chunk = buffer.subarray(0, count)
      const newline = chunk.indexOf(10)
      chunks.push(newline === -1 ? chunk : chunk.subarray(0, newline))
      if (newline !== -1) {
        return parseAgentHookJson(Buffer.concat(chunks).toString('utf8'))
      }
    }
  } catch {
    // Missing, partial or unreadable origin is re-observed on the next ordinary hook.
  } finally {
    await handle?.close().catch(() => {})
  }
  return undefined
}

/** Copilot's events.jsonl has its own turn records; every other transcript reads with the shared rules. */
export type AssistantTranscriptFormat = 'shared' | 'copilot'

export function readLastAssistantFromTranscriptOnce(
  transcriptPath: string,
  format: AssistantTranscriptFormat = 'shared'
): string | undefined {
  return readLastTextFromTranscriptOnce(transcriptPath, assistantLineExtractor(format)) || undefined
}

function assistantLineExtractor(
  format: AssistantTranscriptFormat
): (line: string) => string | undefined {
  return format === 'copilot' ? new CopilotReplyLineReader().extract : extractAssistantTextFromLine
}

export function readLastTextFromTranscriptOnce(
  transcriptPath: string,
  extractLineText: (line: string) => string | undefined
): string | undefined {
  return scanFileRegionsBackward(
    transcriptPath,
    { chunkBytes: TRANSCRIPT_CHUNK_BYTES, maxScanBytes: TRANSCRIPT_MAX_SCAN_BYTES },
    (region) => findLastExtractedTranscriptLineText(region.toString('utf8'), extractLineText)
  )
}

/** Async twin of readLastTextFromTranscriptOnce for event-loop callers. */
export function readLastTextFromTranscriptAsync(
  transcriptPath: string,
  extractLineText: (line: string) => string | undefined,
  keepReading?: () => boolean,
  floor?: number,
  onError?: () => void
): Promise<string | undefined> {
  return scanFileRegionsBackwardAsync(
    transcriptPath,
    { chunkBytes: TRANSCRIPT_CHUNK_BYTES, maxScanBytes: TRANSCRIPT_MAX_SCAN_BYTES, floor },
    (region) => findLastExtractedTranscriptLineText(region.toString('utf8'), extractLineText),
    keepReading,
    onError
  )
}

/** For event-loop callers: the same scan as readLastAssistantFromTranscriptOnce, without blocking. */
export async function readLastAssistantFromTranscriptAsync(
  transcriptPath: string,
  keepReading?: () => boolean,
  /** A retry passes the size its last scan saw: only lines reaching past it are searched again. */
  floor?: number,
  onError?: () => void,
  format: AssistantTranscriptFormat = 'shared'
): Promise<string | undefined> {
  const text = await readLastTextFromTranscriptAsync(
    transcriptPath,
    assistantLineExtractor(format),
    keepReading,
    floor,
    onError
  )
  return text || undefined
}

export function findLastExtractedTranscriptLineText(
  text: string,
  extractLineText: (line: string) => string | undefined
): string | undefined {
  let lineEnd = text.length

  while (lineEnd > 0) {
    const index = text.lastIndexOf('\n', lineEnd - 1)

    const line = text.slice(index + 1, lineEnd).trim()
    if (line.length > 0) {
      const extracted = extractLineText(line)
      if (extracted !== undefined) {
        return extracted
      }
    }
    lineEnd = index
  }

  return undefined
}
