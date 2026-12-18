import { parseJsonObject } from '../../../ai-vault/parsing/session-json-object'
import {
  decodeLumoTranscriptMessage,
  lumoSessionHeader
} from '../../../lumo/lumo-session-transcript'
import type { JournalPayloadLimits } from '../item-lifecycle/journal-payload-bounds'
import {
  assertAdoptedSourceIdentity,
  type AdoptedTranscriptSource
} from './adopted-transcript-source'
import {
  prepareRecordIdTranscriptImport,
  type RecordIdImportResult
} from './journal-record-id-import'

export async function prepareLumoImport(
  sessionId: string,
  options: { filePath?: string; source?: AdoptedTranscriptSource; signal?: AbortSignal },
  limits: JournalPayloadLimits,
  retainedBytes: number
): Promise<RecordIdImportResult> {
  const { filePath, source, signal } = options
  if (!filePath) {
    return { ok: false, error: `No transcript found for Lumo session ${sessionId}` }
  }
  let header: ReturnType<typeof lumoSessionHeader> = null
  let nextSequence = 0
  return prepareRecordIdTranscriptImport({
    agent: 'lumo',
    sessionId,
    filePath,
    decode: (line) => {
      const record = parseJsonObject(line)
      if (!record || record.seq !== nextSequence) {
        throw new Error('Invalid Lumo session record.')
      }
      nextSequence++
      if (!header) {
        header = lumoSessionHeader(record)
        if (!header || header.sessionId !== sessionId) {
          throw new Error('The saved conversation does not match the requested Lumo session.')
        }
        return null
      }
      const message = decodeLumoTranscriptMessage(record)
      return message ? { recordId: message.id, message } : null
    },
    validate: async () => {
      if (!header) {
        throw new Error('The saved Lumo conversation is missing its session header.')
      }
      if (source) {
        await assertAdoptedSourceIdentity(source, header, true, signal, 'lumo')
      }
    },
    signal,
    limits,
    retainedBytes
  })
}
