import { agentJournalItemKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentType } from '../../../../../shared/agent-status/contracts/agent-status-types'
import { resolveNativeChatTranscriptAgent } from '../../../../../shared/native-chat/native-chat-agent-support'
import { piSessionHistorySessionsDir } from '../../../../ai-vault/discovery/session-scanner-agent-sources'
import { resolveSessionFilePath } from '../../../session-file-resolver'
import { openTranscriptReadStream } from '../../../transcript-filesystem/wsl-transcript-fs-access'
import { splitTranscriptStreamLines } from '../../../transcript-streaming/transcript-stream-lines'
import { createLegacyIdentityTracker } from '../../../agent-session-journal/history-import/journal-legacy-identity'
import { MAX_LEGACY_IMPORT_RECORD_BYTES } from '../../../agent-session-journal/history-import/journal-legacy-transcript-stream'
import { usableJournalHistoryOrigin } from '../../../agent-session-journal/context-epochs/journal-history-origin'
import type { JournalSqlReads } from '../../../agent-session-journal/journal-sql-reads'
import { asRecord } from '../../../../ai-vault/parsing/session-record-fields'
import { parseJsonObject } from '../../../../ai-vault/parsing/session-json-object'
import { extractString } from '../../../../../shared/text/trimmed-string'

/** Old imports named ID-less items by line. Resolve that exact record within the recorded source. */
export async function resolveLegacyFindAnchor(
  reads: Pick<JournalSqlReads, 'historyOrigin'>,
  anchor: number,
  sourceSessionId: string,
  signal?: AbortSignal
): Promise<string | undefined> {
  const origin = usableJournalHistoryOrigin(await reads.historyOrigin())
  if (origin?.kind !== 'legacy_import') {
    return undefined
  }
  const handle = origin.providerHandle
  const nativeId =
    handle.kind === 'codex'
      ? handle.threadId
      : handle.kind === 'claude'
        ? handle.sessionId
        : handle.value
  if (nativeId !== sourceSessionId) {
    return undefined
  }
  const agent = handle.kind === 'opaque' ? legacyAnchorAgent(handle.agent) : handle.kind
  const transcriptAgent = agent === 'pi' ? 'omp' : resolveNativeChatTranscriptAgent(agent)
  if (!agent || !transcriptAgent || transcriptAgent === 'opencode') {
    return undefined
  }
  const filePath = await resolveSessionFilePath(
    agent === 'pi' ? 'omp' : agent,
    nativeId,
    agent === 'pi' ? { ompSessionsDir: piSessionHistorySessionsDir() } : {},
    signal
  )
  if (!filePath) {
    return undefined
  }
  const tracker = createLegacyIdentityTracker({ agent, transcriptAgent, sessionId: nativeId })
  const source = openTranscriptReadStream(filePath, { start: 0 }, 'exact', signal)
  let offset = 0
  let lineIndex = 0
  let codexOrdinal: number | undefined
  try {
    for await (const record of splitTranscriptStreamLines(source, MAX_LEGACY_IMPORT_RECORD_BYTES)) {
      signal?.throwIfAborted()
      const line = record.line.endsWith('\r') ? record.line.slice(0, -1) : record.line
      const codex = transcriptAgent === 'codex'
      if (codex ? line.trim() : line) {
        const parsed = codex ? parseJsonObject(line) : null
        const payload = asRecord(parsed?.payload)
        if (codex && lineIndex === 0 && payload?.history_mode === 'paginated') {
          codexOrdinal = Number(asRecord(payload.history_base)?.end_ordinal_exclusive ?? 0)
        }
        if (offset === anchor) {
          if (codexOrdinal !== undefined) {
            const id =
              extractString(asRecord(payload?.item)?.id) ??
              extractString(payload?.id) ??
              extractString(parsed?.id) ??
              `#${codexOrdinal}`
            return agentJournalItemKey({
              provider: 'legacy',
              agent,
              sessionId: nativeId,
              recordId: `${nativeId}:${id}`
            })
          }
          return agentJournalItemKey(tracker.identify(line, lineIndex))
        }
        if (codexOrdinal !== undefined) {
          codexOrdinal++
        }
        lineIndex++
      }
      offset += record.byteLength
      if (offset > anchor) {
        break
      }
    }
  } finally {
    source.destroy()
  }
  return undefined
}

function legacyAnchorAgent(value: string): AgentType | undefined {
  switch (value) {
    case 'claude':
    case 'openclaude':
    case 'codex':
    case 'grok':
    case 'omp':
    case 'pi':
      return value
    default:
      return undefined
  }
}
