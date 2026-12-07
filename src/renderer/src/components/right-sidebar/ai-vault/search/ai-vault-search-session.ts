import { useMemo } from 'react'
import type { AiVaultSearchHit } from '../../../../../../shared/ai-vault/search/ai-vault-search-types'
import type {
  AiVaultAgent,
  AiVaultSession
} from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { withAiVaultSessionCwdAliases } from '../../../../../../shared/ai-vault/scanning/ai-vault-session-cwd-aliases'
import type { AiVaultPanelListMode } from '../session-list/ai-vault-session-filters'
import { useAiVaultBookmarkNoteSearch } from '../scope/use-ai-vault-bookmark-note-search'

export function aiVaultSearchHitToSession(
  hit: AiVaultSearchHit,
  executionHostId: ExecutionHostId
): AiVaultSession {
  const filePath = hit.source.filePath ?? ''
  const timestamp = hit.updatedAt ?? ''

  return {
    id: `${executionHostId}:${hit.agent}:${hit.sessionId}:${filePath}`,
    executionHostId,
    agent: hit.agent,
    sessionId: hit.sessionId,
    title: hit.title,
    cwd: hit.cwd,
    branch: hit.branch,
    model: null,
    filePath,
    codexHome: hit.source.codexHome ?? null,
    createdAt: null,
    updatedAt: hit.updatedAt,
    modifiedAt: timestamp,
    messageCount: hit.messageCount,
    totalTokens: 0,
    previewMessages: [],
    queuedMessageCount: 0,
    subagentTranscriptCount: 0,
    resumeCommand: hit.resumeCommand ?? '',
    subagent: null,
    ...(hit.accountHome !== undefined
      ? { accountHome: hit.accountHome, accountWslDistro: hit.accountWslDistro }
      : {}),
    ...(hit.structuredSession ? { structuredSession: hit.structuredSession } : {})
  }
}

/** Hits carry no turns and remote hosts cannot reparse a first prompt, so borrow the scanned row's preview. */
export function withAiVaultHistoryPreviews(
  hitSessions: AiVaultSession[],
  history: readonly AiVaultSession[]
): AiVaultSession[] {
  if (hitSessions.length === 0 || history.length === 0) {
    return hitSessions
  }
  // Browser and phone hits are redacted of their transcript path, so join on host, agent and session id; skip ambiguous ones.
  const historyByIdentity = new Map<string, AiVaultSession | null>()
  for (const session of history) {
    const key = previewIdentity(session)
    historyByIdentity.set(key, historyByIdentity.has(key) ? null : session)
  }
  return hitSessions.map((hitSession) => {
    const row = historyByIdentity.get(previewIdentity(hitSession))
    const sameFile = row && (!hitSession.filePath || hitSession.filePath === row.filePath)
    const hydrated = sameFile
      ? {
          ...withAiVaultSessionCwdAliases(hitSession, row),
          ...(row.antigravityArtifactPath
            ? { antigravityArtifactPath: row.antigravityArtifactPath }
            : {})
        }
      : hitSession
    return row && hitSession.previewMessages.length === 0
      ? {
          ...hydrated,
          previewMessages: row.previewMessages,
          ...(row.previewMessagesTruncated ? { previewMessagesTruncated: true } : {}),
          ...(row.lastUserPrompt !== undefined ? { lastUserPrompt: row.lastUserPrompt } : {}),
          ...(row.firstUserPrompt !== undefined ? { firstUserPrompt: row.firstUserPrompt } : {})
        }
      : hydrated
  })
}

function previewIdentity(
  session: Pick<AiVaultSession, 'executionHostId' | 'agent' | 'sessionId'>
): string {
  return JSON.stringify([session.executionHostId, session.agent, session.sessionId])
}

export function canResumeAiVaultSearchHit(hit: AiVaultSearchHit): boolean {
  return (
    hit.structuredSession !== undefined ||
    (hit.source.presence === 'present' && hit.resumeCommand !== undefined)
  )
}

export function hasAiVaultSearchHitPath(hit: AiVaultSearchHit): boolean {
  return hit.source.presence === 'present' && hit.source.filePath !== undefined
}

/**
 * What the panel lists for the current search state, and which sessions feed its project and
 * worktree lookups. Bookmarked sessions whose note matches the query are listed with the hits.
 */
export function useAiVaultPanelSearchSessions(
  search: {
    searching: boolean
    loading: boolean
    answered: boolean
    hits: readonly AiVaultSearchHit[]
    replyEmpty: boolean
    sessions: AiVaultSession[]
  },
  history: readonly AiVaultSession[],
  filters: { query: string; agents: readonly AiVaultAgent[] }
) {
  const { notes, noteMatches } = useAiVaultBookmarkNoteSearch({
    ...filters,
    searching: search.searching,
    history
  })
  const searchSessions = useMemo(() => {
    const hits = withAiVaultHistoryPreviews(search.sessions, history)
    if (noteMatches.length === 0) {
      return hits
    }
    const listed = new Set(noteMatches.map((session) => session.id))
    return [...noteMatches, ...hits.filter((session) => !listed.has(session.id))]
  }, [history, noteMatches, search.sessions])
  // Until this query's first reply, older hits stay dimmed or, with none, title matches fill the wait.
  const waitingForHits = search.searching && search.loading && !search.answered
  // An empty reply keeps those title matches (#47055); hits removed by a delete don't bring them back.
  const searchTitles = search.hits.length === 0 && (waitingForHits || search.replyEmpty)
  const showHits = search.searching && !searchTitles
  const listMode: AiVaultPanelListMode = search.searching
    ? searchTitles
      ? 'search-titles'
      : 'search-hits'
    : 'browse'
  return {
    bookmarkNotes: notes,
    listMode,
    stale: waitingForHits && search.hits.length > 0,
    sessions: showHits ? searchSessions : history,
    // Project and worktree lookups scan sessions against every worktree. Keep them on history
    // unless hits are on screen, so an empty reply doesn't rebuild them on every pause in typing.
    resolverSessions: showHits && searchSessions.length > 0 ? searchSessions : history
  }
}
