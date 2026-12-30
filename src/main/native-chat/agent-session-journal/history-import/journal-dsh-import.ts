import { reconcileDshTaskFailures } from '#shared/agent-session/journal/agent-session-journal-dsh-results'
import {
  decodeDshTranscriptLine,
  isSupportedDshSessionVersion,
  parseDshSessionHeader,
  type DshSessionHeader
} from '../../../dsh/dsh-session-transcript'
import { createDshTranscriptBackgroundTaskTracker } from '../../../dsh/dsh-transcript-background-tasks'
import { dshSessionIdFromFilePath } from '#shared/dsh-session-log'
import { parseJsonObject } from '../../../ai-vault/parsing/session-json-object'
import { isZstdTranscriptPath } from '../../transcript-streaming/transcript-zstd-decompression'
import type { JournalPayloadLimits } from '../item-lifecycle/journal-payload-bounds'
import {
  assertAdoptedSourceIdentity,
  type AdoptedTranscriptSource
} from './adopted-transcript-source'
import {
  prepareRecordIdTranscriptImport,
  type RecordIdImportResult
} from './journal-record-id-import'

/** Imports a DSH session's newest conversation records, validating session id, version, non-subagent origin, and cwd. */
export async function prepareDshImport(
  sessionId: string,
  options: { filePath?: string; source?: AdoptedTranscriptSource; signal?: AbortSignal },
  limits: JournalPayloadLimits,
  retainedBytes: number
): Promise<RecordIdImportResult> {
  const { filePath, source } = options
  if (!filePath) {
    return { ok: false, error: `No transcript found for dsh session ${sessionId}` }
  }
  if (dshSessionIdFromFilePath(filePath) !== sessionId) {
    return {
      ok: false,
      error: 'The saved conversation does not match the requested provider identity.'
    }
  }
  let header: DshSessionHeader | null = null
  const backgroundJobs = createDshTranscriptBackgroundTaskTracker(sessionId)
  const prepared = await prepareRecordIdTranscriptImport({
    agent: 'dsh',
    sessionId,
    filePath,
    decode: (line, fallbackId) => {
      backgroundJobs.observeLine(line, fallbackId)
      return decodeDshTranscriptLine(line, fallbackId)
    },
    observe: (line) => {
      const parsed = parseJsonObject(line)
      if (!parsed || parsed.type !== 'session') {
        return false
      }
      header = parseDshSessionHeader(parsed)
      return header !== null
    },
    validate: async () => {
      if (!header) {
        throw new Error('The saved DSH conversation is missing its session header.')
      }
      if (!isSupportedDshSessionVersion(header.version)) {
        throw new Error(`Unsupported DSH session format version v${header.version}.`)
      }
      if (header.subagent) {
        throw new Error('Subagent sessions cannot be resumed as top-level chats.')
      }
      if (source) {
        await assertAdoptedSourceIdentity(
          source,
          { sessionId: header.id, cwd: header.cwd },
          true,
          options.signal,
          'dsh'
        )
      }
    },
    salvageTrailingZstdError: isZstdTranscriptPath(filePath),
    signal: options.signal,
    limits,
    retainedBytes
  })
  if (prepared.ok) {
    reconcileDshTaskFailures(prepared.items)
    const jobItems = backgroundJobs.buildItems()
    if (jobItems.length > 0) {
      prepared.items.push(...jobItems)
    }
  }
  return prepared
}
