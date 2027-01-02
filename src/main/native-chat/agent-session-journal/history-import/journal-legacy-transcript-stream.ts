import { decodeClaudeTranscriptLine } from '../../transcript-decoding/transcript-line-decoders-claude'
import { decodeCodexTranscriptLine } from '../../transcript-decoding/transcript-line-decoders-codex'
import { decodeCopilotTranscriptLine } from '../../transcript-decoding/transcript-line-decoders-copilot'
import { decodeGrokTranscriptLine } from '../../transcript-decoding/transcript-line-decoders-grok'
import { decodeMuseTranscriptLine } from '../../transcript-decoding/transcript-line-decoders-muse'
import { decodeOmpChatTranscriptLine } from '../../transcript-decoding/transcript-line-decoders-omp'
import { createReadStream } from 'node:fs'
import { decodeTranscriptStream } from '../../transcript-streaming/transcript-stream-lines'
import {
  isZstdTranscriptPath,
  zstdTranscriptStream
} from '../../transcript-streaming/transcript-zstd-decompression'
import {
  readCodexLocalHistory,
  type CodexHistoryRecord
} from '../../transcript-history/codex/codex-local-history'

export const MAX_LEGACY_IMPORT_RECORD_BYTES = 16 * 1024 * 1024

function isZstdTruncationError(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'Z_BUF_ERROR'
}

export async function readLegacyImportTranscript(
  input: {
    filePath: string
    codex: boolean
    roots?: readonly string[]
    codexSources?: Parameters<typeof readCodexLocalHistory>[0]['codexSources']
    signal?: AbortSignal
    salvageTrailingZstdError?: () => boolean
  },
  visit: (line: string, fallbackId: string, recordId?: string, selected?: boolean) => null,
  visitRecord?: (record: CodexHistoryRecord) => void
): Promise<{ consumedBytes: number; salvaged?: boolean }> {
  if (input.codex) {
    return {
      consumedBytes: await readCodexLocalHistory({
        ...input,
        visitRecord,
        visit: (line, fallbackId, selected, recordId) => visit(line, fallbackId, recordId, selected)
      })
    }
  }
  input.signal?.throwIfAborted()
  const streamOptions = input.signal ? { signal: input.signal } : undefined
  if (isZstdTranscriptPath(input.filePath)) {
    const raw = createReadStream(input.filePath, streamOptions)
    let rawError: unknown = null
    raw.once('error', (error) => {
      rawError = error
    })
    const stream = zstdTranscriptStream(raw)
    let decoderError: unknown = null
    stream.once('error', (error) => {
      decoderError = error
    })
    try {
      return await decodeTranscriptStream(
        stream,
        input.filePath,
        0,
        visit,
        true,
        MAX_LEGACY_IMPORT_RECORD_BYTES
      )
    } catch (error) {
      // Tolerate a truncated trailing zstd frame (Z_BUF_ERROR) once a valid header and record decoded;
      // mid-stream corruption, raw FS errors, aborts, and record-limit failures still propagate.
      if (
        rawError === null &&
        decoderError === error &&
        isZstdTruncationError(error) &&
        input.salvageTrailingZstdError?.()
      ) {
        return { consumedBytes: 0, salvaged: true }
      }
      throw error
    }
  }
  return decodeTranscriptStream(
    createReadStream(input.filePath, streamOptions),
    input.filePath,
    0,
    visit,
    true,
    MAX_LEGACY_IMPORT_RECORD_BYTES
  )
}

export const TRANSCRIPT_DECODERS = {
  claude: decodeClaudeTranscriptLine,
  codex: (line: string, fallbackId: string) =>
    decodeCodexTranscriptLine(line, fallbackId, { historyImport: true }),
  copilot: decodeCopilotTranscriptLine,
  grok: decodeGrokTranscriptLine,
  muse: decodeMuseTranscriptLine,
  omp: decodeOmpChatTranscriptLine
} as const
