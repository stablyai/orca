import { extractString } from '../../../../shared/text/trimmed-string'
import { parseJsonObject } from '../../../ai-vault/parsing/session-json-object'
import { decodeClaudeTranscriptLine } from '../../transcript-decoding/transcript-line-decoders-claude'
import type { JournalPayloadLimits } from '../item-lifecycle/journal-payload-bounds'
import {
  adoptedTranscriptSourceObserver,
  type AdoptedTranscriptSource
} from './adopted-transcript-source'
import {
  prepareRecordIdTranscriptImport,
  type RecordIdImportResult
} from './journal-record-id-import'
import { MAX_LEGACY_IMPORT_RECORD_BYTES } from './journal-legacy-transcript-stream'

/** Reuse the Claude-format content decoder while keeping Qoder CN's journal identities separate. */
export async function prepareQoderCnImport(
  sessionId: string,
  options: { filePath?: string; source?: AdoptedTranscriptSource; signal?: AbortSignal },
  limits: JournalPayloadLimits,
  retainedBytes: number
): Promise<RecordIdImportResult> {
  if (!options.filePath) {
    return { ok: false, error: `No transcript found for qoder-cn session ${sessionId}` }
  }
  const source = options.source
    ? adoptedTranscriptSourceObserver({
        agent: 'qoder-cn',
        filePath: options.filePath,
        source: options.source,
        maxSourceBytes: MAX_LEGACY_IMPORT_RECORD_BYTES,
        signal: options.signal
      })
    : null
  return prepareRecordIdTranscriptImport({
    agent: 'qoder-cn',
    sessionId,
    filePath: options.filePath,
    decode: (line, fallbackId) => {
      const recordedSessionId = extractString(parseJsonObject(line)?.sessionId)
      if (recordedSessionId && recordedSessionId !== sessionId) {
        throw new Error('The saved conversation does not match the requested provider identity.')
      }
      const message = decodeClaudeTranscriptLine(line, fallbackId)
      return message ? { recordId: message.id, message } : null
    },
    observe: source?.observe,
    validate: source?.validate,
    signal: options.signal,
    limits,
    retainedBytes
  })
}
