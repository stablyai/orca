import {
  hasAiVaultSearchQueryOperators,
  type AiVaultSearchQuerySplit
} from '../../../shared/ai-vault/search/ai-vault-search-query-operators'
import { matchesAiVaultQueryOperators } from '../../../shared/ai-vault/session-display/ai-vault-session-filters'
import { toComposedSearchQuery } from '../../../shared/quick-open/quick-open-path-search'
import { cwdKey } from '../storage/session-search-file-records'
import type { SessionSearchFilters, SessionSearchMovedSession } from './session-search-engine-types'
import type { RetrievalScope } from './session-search-retrieval'
import { sessionSearchChildPrefix, sessionSearchScopeMatcher } from './session-search-scope-match'

type SessionRowPredicate = {
  conditions: string[]
  values: (string | number)[]
}

/** Population SQL and point eligibility share all predicates and scope normalization. */
export type SessionRowFilter = SessionRowPredicate & {
  candidate: SessionRowPredicate
  matchesScope: (row: { cwdKey: string | null; agent: string; sessionId: string }) => boolean
}

// Use the sidebar’s cwd identity so indexed sessions and scopes share path normalization.
const CWD = 'cwd_key'

/** Keep repo:/path: in the sidebar’s JS matcher; SQL LIKE differs on Unicode and path semantics. */
export function sessionRowFilter(
  filters: SessionSearchFilters,
  cutoffMs: number | null = null
): SessionRowFilter {
  const candidate: SessionRowPredicate = { conditions: [], values: [] }
  if (cutoffMs !== null) {
    candidate.conditions.push(
      'EXISTS (SELECT 1 FROM files WHERE session_row_id = sessions.id AND mtime_ms >= ?)'
    )
    candidate.values.push(cutoffMs)
  }
  if (filters.agents && filters.agents.length > 0) {
    candidate.conditions.push(`agent IN (${filters.agents.map(() => '?').join(',')})`)
    candidate.values.push(...filters.agents)
  }
  if (filters.since) {
    candidate.conditions.push('updated_at >= ?')
    candidate.values.push(filters.since)
  }
  const filter: SessionRowFilter = {
    conditions: [...candidate.conditions],
    values: [...candidate.values],
    candidate,
    matchesScope: () => true
  }
  if (filters.scopePaths && filters.scopePaths.length > 0) {
    // Unkeyable scopes must not widen a scoped query to every session.
    const keys = filters.scopePaths.flatMap((path) => wellFormedKey(path) ?? [])
    const inScope = sessionSearchScopeMatcher(keys)
    const moved = filters.movedSessions ?? []
    // A moved chat belongs to the scope that holds its new folder, never to the one it left.
    const movedKeys = new Map(
      moved.map(({ agent, sessionId, cwd }) => [
        movedSessionKey(agent, sessionId),
        wellFormedKey(cwd)
      ])
    )
    filter.matchesScope = ({ cwdKey: key, agent, sessionId }) => {
      const id = movedSessionKey(agent, sessionId)
      return inScope(movedKeys.has(id) ? (movedKeys.get(id) ?? null) : key)
    }
    if (keys.length === 0) {
      filter.conditions.push('0 = 1')
      return filter
    }
    let scoped = SCOPE_CONDITION
    filter.values.push(JSON.stringify(keys.map(scopeRange)))
    if (moved.length > 0) {
      scoped = `(${scoped} AND NOT ${MOVED_SESSIONS_CONDITION})`
      filter.values.push(sessionPairs(moved))
      const movedIn = moved.filter(({ agent, sessionId }) =>
        inScope(movedKeys.get(movedSessionKey(agent, sessionId)) ?? null)
      )
      if (movedIn.length > 0) {
        scoped = `(${scoped} OR ${MOVED_SESSIONS_CONDITION})`
        filter.values.push(sessionPairs(movedIn))
      }
    }
    filter.conditions.push(scoped)
  }
  return filter
}

/** Reuse panel operator matching; repo labels fall back to folder labels without a project map. */
export function sessionOperatorFilter(
  split: AiVaultSearchQuerySplit,
  filters: SessionSearchFilters
): RetrievalScope['matchesOperators'] {
  if (!hasAiVaultSearchQueryOperators(split)) {
    return () => true
  }
  const movedCwds = new Map(
    (filters.movedSessions ?? []).map(({ agent, sessionId, cwd }) => [
      movedSessionKey(agent, sessionId),
      cwd
    ])
  )
  const repoTerms = split.repoTerms.map(toComposedSearchQuery)
  const pathTerms = split.pathTerms.map(toComposedSearchQuery)
  // A moved chat's folder operators match its new folder; the transcript path stays its own.
  return (session) =>
    matchesAiVaultQueryOperators(
      {
        cwd: movedCwds.get(movedSessionKey(session.agent, session.session_id)) ?? session.cwd,
        filePath: session.file_path
      },
      { repoTerms, pathTerms }
    )
}

function movedSessionKey(agent: string, sessionId: string): string {
  return `${agent}\0${sessionId}`
}

function wellFormedKey(path: string): string | null {
  return cwdKey(path)?.toWellFormed() ?? null
}

function sessionPairs(sessions: readonly SessionSearchMovedSession[]): string {
  return JSON.stringify(sessions.map(({ agent, sessionId }) => [agent, sessionId]))
}

// Why: population queries must seek the scope once, before counting accepted rows for LIMIT.
const SCOPE_CONDITION = `id IN (
  SELECT scoped.id FROM json_each(?) AS scope JOIN sessions AS scoped
    ON scoped.${CWD} = scope.value ->> 0
    OR (scoped.${CWD} >= scope.value ->> 1 AND scoped.${CWD} < scope.value ->> 2)
)`

// Sessions named by identity, found through the session_id index.
const MOVED_SESSIONS_CONDITION = `id IN (
  SELECT named.id FROM json_each(?) AS wanted JOIN sessions AS named
    ON named.session_id = wanted.value ->> 1 AND named.agent = wanted.value ->> 0
)`

function scopeRange(scopeKey: string): [string, string, string] {
  const children = sessionSearchChildPrefix(scopeKey)
  return [scopeKey, children, nextAfterPrefix(children)]
}

/** Upper bound for every string starting with prefix. */
function nextAfterPrefix(prefix: string): string {
  return prefix.slice(0, -1) + String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1)
}
