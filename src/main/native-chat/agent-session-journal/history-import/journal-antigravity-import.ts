import { createReadStream } from 'node:fs'
import { throwIfSignalAborted } from '../../../../shared/concurrency/abort-signal-reason'
import { antigravityConversationIdFromTranscriptPath } from '../../../ai-vault/scanners/antigravity/session-scanner-antigravity-paths'
import { decodeAntigravityTranscriptLine } from '../../transcript-decoding/transcript-line-decoders-antigravity'
import { decodeTranscriptStream } from '../../transcript-streaming/transcript-stream-lines'
import {
  isZstdTranscriptPath,
  zstdTranscriptStream
} from '../../transcript-streaming/transcript-zstd-decompression'
import type { JournalPayloadLimits } from '../item-lifecycle/journal-payload-bounds'
import { MAX_LEGACY_IMPORT_RECORD_BYTES } from './journal-legacy-transcript-stream'
import {
  prepareRecordIdTranscriptImport,
  type RecordIdImportResult
} from './journal-record-id-import'

/** An agy conversation's newest words from its transcript; agy step indexes are stable, so they
 *  are the journal's record ids. The transcript lives under the conversation's own folder, so
 *  that folder must name the conversation being adopted. */
export async function prepareAntigravityImport(
  sessionId: string,
  options: { filePath?: string; signal?: AbortSignal },
  limits: JournalPayloadLimits,
  retainedBytes: number
): Promise<RecordIdImportResult> {
  if (!options.filePath) {
    return { ok: false, error: `No transcript found for antigravity session ${sessionId}` }
  }
  if (antigravityConversationIdFromTranscriptPath(options.filePath) !== sessionId) {
    return {
      ok: false,
      error: 'The saved conversation does not match the requested provider identity.'
    }
  }
  return prepareRecordIdTranscriptImport({
    agent: 'antigravity',
    sessionId,
    filePath: options.filePath,
    decode: decodeAntigravityTranscriptLine,
    signal: options.signal,
    limits,
    retainedBytes
  })
}

/** Stop as soon as one message decodes so admission never scans a full transcript to EOF. */
export async function checkAntigravityTranscriptReadable(
  sessionId: string,
  filePath: string,
  signal?: AbortSignal
): Promise<'ok' | 'empty' | 'unreadable'> {
  throwIfSignalAborted(signal)
  if (antigravityConversationIdFromTranscriptPath(filePath) !== sessionId) {
    return 'unreadable'
  }
  const found = new AbortController()
  let hasMessage = false
  try {
    const raw = createReadStream(filePath, {
      signal: signal ? AbortSignal.any([signal, found.signal]) : found.signal
    })
    await decodeTranscriptStream(
      isZstdTranscriptPath(filePath) ? zstdTranscriptStream(raw) : raw,
      filePath,
      0,
      (line) => {
        throwIfSignalAborted(signal)
        if (!hasMessage && decodeAntigravityTranscriptLine(line)) {
          hasMessage = true
          found.abort()
        }
        return null
      },
      true,
      MAX_LEGACY_IMPORT_RECORD_BYTES
    )
  } catch (error) {
    if (signal?.aborted) {
      throw error
    }
    if (!found.signal.aborted) {
      return 'unreadable'
    }
  }
  return hasMessage ? 'ok' : 'empty'
}
