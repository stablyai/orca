import type { AiVaultSessionTitleRequest } from '../../../shared/ai-vault/contracts/ai-vault-session-title'
import { antigravitySummariesDbPathFromTranscriptPath } from '../scanners/antigravity/session-scanner-antigravity-paths'
import { readLocalAntigravitySummaryTitles } from '../scanners/antigravity/session-scanner-antigravity-summaries-db'

/** `(databasePath, conversationId) => picker title`, or `null` when the store cannot name it. */
export type AntigravitySummaryTitleLookup = (
  dbPath: string,
  sessionId: string
) => Promise<string | null>

/** A `/resume` rename lands in `conversation_summaries.title`, so a metadata miss falls back to it, once per database. */
export function createAntigravitySummaryTitleLookup(
  requests: readonly AiVaultSessionTitleRequest[],
  signal?: AbortSignal
): AntigravitySummaryTitleLookup {
  const idsByDbPath = new Map<string, string[]>()
  for (const request of requests) {
    const transcriptPath = request.transcriptPath?.trim()
    if (request.agent !== 'antigravity' || !transcriptPath) {
      continue
    }
    const dbPath = antigravitySummariesDbPathFromTranscriptPath(transcriptPath)
    if (!dbPath) {
      continue
    }
    const ids = idsByDbPath.get(dbPath)
    if (ids) {
      if (!ids.includes(request.sessionId)) {
        ids.push(request.sessionId)
      }
    } else {
      idsByDbPath.set(dbPath, [request.sessionId])
    }
  }
  const pending = new Map<string, Promise<Map<string, string>>>()
  return async (dbPath, sessionId) => {
    const ids = idsByDbPath.get(dbPath)
    if (!ids) {
      return null
    }
    let titles = pending.get(dbPath)
    if (!titles) {
      // A missing, unreadable, or title-less store only loses this fallback, never the row's title.
      titles = readLocalAntigravitySummaryTitles(dbPath, ids, signal).then(
        (read) => read ?? new Map<string, string>(),
        () => new Map<string, string>()
      )
      pending.set(dbPath, titles)
    }
    return (await titles).get(sessionId) ?? null
  }
}
