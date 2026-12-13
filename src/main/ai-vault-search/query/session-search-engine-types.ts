import type { AiVaultAgent } from '../../../shared/ai-vault/contracts/ai-vault-types'
import type { AiVaultSearchNamedSession } from '../../../shared/ai-vault/search/ai-vault-search-title-match'
import type { TranscriptMessageRole } from '../../ai-vault/transcripts/session-transcript-consumers'

// Bound planning cost for long queries, including single-token pastes.
export const SESSION_SEARCH_QUERY_MAX_LENGTH = 512

// Double brackets reduce collisions with code syntax in transcript snippets.
export const SESSION_SEARCH_SNIPPET_MARK_OPEN = '[['
export const SESSION_SEARCH_SNIPPET_MARK_CLOSE = ']]'

/** Conversation searches prose; all also searches conversation identifier tokens. */
export type SessionSearchScope = 'conversation' | 'all'

export type SessionSearchSort = 'relevance' | 'newest'

/** A moved chat's transcript keeps its old folder; scope and path:/repo: use this one instead. */
export type SessionSearchMovedSession = { agent: string; sessionId: string; cwd: string }

export type SessionSearchFilters = {
  agents?: readonly AiVaultAgent[]
  /** Only sessions whose cwd is that path or inside it. */
  scopePaths?: readonly string[]
  /** Chats moved to another project, with the folder each is filed under now. */
  movedSessions?: readonly SessionSearchMovedSession[]
  /** ISO timestamp; only sessions updated at or after it. */
  since?: string
  sort?: SessionSearchSort
}

export type SessionSearchRequest = {
  query: string
  /** Default `all`. */
  scope?: SessionSearchScope
  limit?: number
  /** From a previous response's `page.cursor`; only valid in its own generation. */
  cursor?: string
  filters?: SessionSearchFilters
  /** Sessions whose name matches the query outside the index; listed as title matches. */
  namedSessions?: readonly AiVaultSearchNamedSession[]
  /** False searches message text only, for a caller that matches names itself. */
  titles?: boolean
}

export type SessionSearchRoute = 'phrase' | 'and' | 'or' | 'typo+phrase' | 'typo+and' | 'typo+or'

export type SessionSearchPlannerReport = {
  route: SessionSearchRoute
  /** Full searched term sequence; repaired terms use index spelling, untouched terms retain input case. */
  repairedTerms?: string[]
  tier: SessionSearchScope
}

/** Index evidence only: search never stats transcripts, so a missing file row means unverifiable. */
export type SessionSearchSourcePresence = 'present' | 'unverifiable'

export type SessionSearchEvidence = {
  role: TranscriptMessageRole
  timestamp: string | null
  /** FTS5 snippet with the matched terms wrapped in `[[` `]]`. */
  snippet: string
  snippetTruncated?: boolean
}

export type SessionSearchHit = {
  agent: AiVaultAgent
  sessionId: string
  filePath: string
  codexHome: string | null
  title: string
  cwd: string | null
  branch: string | null
  updatedAt: string | null
  messageCount: number
  resumeCommand: string
  score: number
  /** Sessions folded into this hit (identical short transcripts); absent when unique. */
  duplicateCount?: number
  source: SessionSearchSourcePresence
  /** Null when the operators alone put this session on the page, with no text match. */
  evidence: SessionSearchEvidence | null
}

export type SessionSearchPage = {
  cursor: string | null
  hasMore: boolean
}

export type SessionSearchTruncation = {
  /** Retrieval hit a candidate or scan limit; some matching sessions may be absent from every page. */
  candidates: boolean
  /** Hits on this page whose snippet was cut. */
  snippets: number
  /** Query length or term limits dropped input; a miss may omit matches for the dropped text. */
  query: boolean
}

export type SessionSearchResponse = {
  hits: SessionSearchHit[]
  planner: SessionSearchPlannerReport
  page: SessionSearchPage
  truncated: SessionSearchTruncation
  /** The index snapshot these hits came from; a cursor is only valid within it. */
  generation: number
  durationMs: number
}
