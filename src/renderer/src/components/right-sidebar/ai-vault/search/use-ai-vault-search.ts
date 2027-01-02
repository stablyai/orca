import { useEffect, useMemo, useRef, useState } from 'react'
import type {
  AiVaultSearchHit,
  AiVaultSearchRequest,
  AiVaultSearchResponse
} from '#shared/ai-vault/search/ai-vault-search-types'
import {
  ALL_EXECUTION_HOSTS_SCOPE,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId,
  type ExecutionHostScope
} from '#shared/execution-host/execution-host'
import type {
  AiVaultAgent,
  AiVaultSearchSort,
  AiVaultSession
} from '#shared/ai-vault/contracts/ai-vault-types'
import type { AiVaultSearchScopeIdentity } from '#shared/ai-vault/search/ai-vault-search-scope'
import { resolveAiVaultSearchSettings } from '#shared/ai-vault/search/ai-vault-search-settings'
import { aiVaultSearchQueryHasWords } from '#shared/ai-vault/search/ai-vault-search-title-match'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useAiVaultAssociationObservation } from '../scanning/ai-vault-association-observation'
import { aiVaultSearchHitToSession } from './ai-vault-search-session'
import { terminalSessionsNamed } from '@/lib/agent-session/history/session-names/terminal-session-name-search'

export type AiVaultSearchSend = (
  request: AiVaultSearchRequest,
  scope: ExecutionHostScope,
  isWanted: () => boolean
) => Promise<AiVaultSearchResponse>

type SearchIdentity = {
  request: AiVaultSearchRequest | null
  scope: ExecutionHostScope | null
  policyKey: string
  revision: number
}

function isSameSearch(left: SearchIdentity, right: Omit<SearchIdentity, 'revision'>): boolean {
  return (
    left.request === right.request &&
    left.scope === right.scope &&
    left.policyKey === right.policyKey
  )
}

function withEarlierFreshness(
  earlier: SearchPage | null,
  next: AiVaultSearchResponse
): AiVaultSearchResponse {
  return earlier?.response?.kind === 'results' &&
    next.kind === 'results' &&
    earlier.response.truncated.freshness &&
    !next.truncated.freshness
    ? { ...next, truncated: { ...next.truncated, freshness: true } }
    : next
}

// One shared empty list, so "no hits" keeps the same identity across renders.
const NO_HITS: readonly AiVaultSearchHit[] = Object.freeze([])

type SearchPage = {
  identity: SearchIdentity
  hits: AiVaultSearchHit[]
  /** What the pages so far brought; removing a hit does not change it. */
  received: { hits: boolean; text: boolean }
  response: AiVaultSearchResponse | null
  error: boolean
  loading: boolean
}

export function useAiVaultSearch(
  request: AiVaultSearchRequest | null,
  scope: ExecutionHostScope | null,
  policyKey: string,
  debounceMs = 250,
  /** Sends one page if it is still wanted then; memoize it, since a new one searches again. */
  send?: AiVaultSearchSend
) {
  const associations = useAiVaultAssociationObservation(request ? scope : null)
  const [page, setPage] = useState<SearchPage | null>(null)
  const [manual, setManual] = useState<SearchIdentity | null>(null)
  const latestTokenRef = useRef(0)
  const pendingFreshTokenRef = useRef<number | null>(null)
  const loadPage = useRef<((cursor: string) => void) | null>(null)
  const revision =
    manual !== null && isSameSearch(manual, { request, scope, policyKey }) ? manual.revision : 0
  const identity = useMemo(
    () => ({ request, scope, policyKey, revision }),
    [request, scope, policyKey, revision]
  )

  useEffect(() => {
    const { request, scope } = identity
    if (!request || !scope) {
      pendingFreshTokenRef.current = null
      return
    }
    let cancelled = false
    let pending = false
    let followUp = false
    let started = false
    const searchSessions: AiVaultSearchSend = send ?? window.api.aiVault.searchSessions
    const isWanted = (): boolean => !cancelled
    const immediate = identity.revision > 0
    if (!immediate) {
      pendingFreshTokenRef.current = null
    }
    async function run(cursor?: string) {
      if (pending || cancelled || !request || !scope) {
        return
      }
      pending = true
      started = true
      const wantFresh =
        cursor === undefined &&
        identity.revision > 0 &&
        pendingFreshTokenRef.current === identity.revision
      const pageRequest: AiVaultSearchRequest = cursor
        ? { ...request, cursor }
        : wantFresh
          ? { ...request, freshness: 'wait-until-current' }
          : request
      const clearPendingFresh = (): void => {
        if (wantFresh && pendingFreshTokenRef.current === identity.revision) {
          pendingFreshTokenRef.current = null
        }
      }
      const revision = associations.getSnapshot()
      const isCurrent = () => !cancelled && revision === associations.getSnapshot()
      // Only a rerun of the same request touches its page, keeping its reply so its cursor survives revalidation.
      setPage((previous) =>
        previous?.identity === identity ? { ...previous, error: false, loading: true } : previous
      )
      try {
        let response = await searchSessions(pageRequest, scope, isWanted)
        let append = Boolean(cursor)
        if (!isCurrent()) {
          return
        }
        if (response.kind === 'stale-cursor') {
          append = false
          response = await searchSessions(request, scope, isWanted)
        }
        if (!isCurrent()) {
          return
        }
        clearPendingFresh()
        setPage((previous) => {
          const earlier = append && previous?.identity === identity ? previous : null
          const results = response.kind === 'results' ? response.hits : null
          return {
            identity,
            hits: results ? (earlier ? appendSearchPage(earlier.hits, results) : results) : [],
            received: {
              hits: (earlier?.received.hits ?? false) || (results?.length ?? 0) > 0,
              text:
                (earlier?.received.text ?? false) ||
                (results?.some((hit) => hit.evidence !== null) ?? false)
            },
            response: withEarlierFreshness(earlier, response),
            error: false,
            loading: false
          }
        })
      } catch {
        if (isCurrent()) {
          clearPendingFresh()
          setPage((previous) => ({
            identity,
            hits: previous?.identity === identity ? previous.hits : [],
            received:
              previous?.identity === identity ? previous.received : { hits: false, text: false },
            response: previous?.identity === identity ? previous.response : null,
            error: true,
            loading: false
          }))
        }
      } finally {
        pending = false
        if (followUp && !cancelled) {
          followUp = false
          void run()
        }
      }
    }
    loadPage.current = (cursor) => void run(cursor)
    const stop = associations.subscribe(() => {
      if (!started) {
        return
      }
      if (pending) {
        followUp = true
      } else {
        void run()
      }
    })
    const timer = setTimeout(() => void run(), immediate ? 0 : debounceMs)
    return () => {
      cancelled = true
      followUp = false
      stop()
      loadPage.current = null
      clearTimeout(timer)
    }
  }, [identity, associations, debounceMs, send])

  // Leaving search drops its hits so returning cannot revive another request's results or cursor.
  if (page && !(request && scope)) {
    setPage(null)
  }
  const current = page?.identity === identity ? page : null
  // Keep the previous reply mounted during a manual retry or refresh of the same search.
  const displayed =
    current ?? (page !== null && isSameSearch(page.identity, identity) ? page : null)
  // Same-host hits stay visible while a newer request is debounced or in flight.
  const shown = current ?? (page?.identity.scope === scope ? page : null)
  const trigger = (fresh: boolean): void => {
    latestTokenRef.current += 1
    pendingFreshTokenRef.current = fresh ? latestTokenRef.current : null
    setManual({ revision: latestTokenRef.current, request, scope, policyKey })
  }
  return {
    hits: shown?.hits ?? NO_HITS,
    /** The hits answer this request; until then they are an older request's, or none. */
    answered: current !== null,
    /** Changes when hits for a different request land, never while one is pending. */
    resultsKey: JSON.stringify(shown ? [shown.identity.scope, shown.identity.request] : null),
    response: displayed?.response ?? null,
    /** The shown reply had no hits; holds while a newer request on this host is pending. */
    replyEmpty: shown?.response?.kind === 'results' && shown.response.hits.length === 0,
    /** The shown reply answered a worded query in full, and its hits were all title matches. */
    replyHasNoText:
      shown?.response?.kind === 'results' &&
      !shown.response.page.hasMore &&
      shown.received.hits &&
      !shown.received.text &&
      aiVaultSearchQueryHasWords(shown.identity.request?.query ?? ''),
    error: displayed?.error ?? false,
    loading: Boolean(request && scope && (!current || current.loading)),
    removeHit: (hit: AiVaultSearchHit) =>
      setPage(
        (previous) =>
          previous && { ...previous, hits: previous.hits.filter((entry) => entry !== hit) }
      ),
    retry: () => trigger(false),
    refresh: () => trigger(true),
    loadMore: () => {
      if (current?.response?.kind === 'results' && current.response.page.cursor) {
        loadPage.current?.(current.response.page.cursor)
      }
    }
  }
}

// Answers that a retry from this client cannot change; `not-ready` can, so it keeps searching.
const TITLE_ONLY_UNAVAILABLE_REASONS = new Set<string>(['disabled', 'no-service'])

// A chat's other conversations can rank onto a later page; it stays listed once.
function appendSearchPage(
  shown: AiVaultSearchHit[],
  page: readonly AiVaultSearchHit[]
): AiVaultSearchHit[] {
  const chatKey = (hit: AiVaultSearchHit) =>
    hit.structuredSession
      ? `${hit.executionHostId ?? ''}\0${hit.structuredSession.sessionId}`
      : null
  const chats = new Set(shown.map(chatKey))
  const added = page.filter((hit) => {
    const key = chatKey(hit)
    return key === null || !chats.has(key)
  })
  // A page of only already-listed chats leaves the list, and everything derived from it, unchanged.
  return added.length === 0 ? shown : [...shown, ...added]
}

// All-host hits name their host; single-host responses belong to the addressed host.
function hitExecutionHostId(hit: AiVaultSearchHit, host: ExecutionHostId | null): ExecutionHostId {
  return host ?? parseExecutionHostId(hit.executionHostId)?.id ?? LOCAL_EXECUTION_HOST_ID
}

export function useAiVaultPanelSearch(
  query: string,
  agents: readonly AiVaultAgent[],
  /** Which scope the host resolves; undefined searches everything it has. */
  within: AiVaultSearchScopeIdentity | undefined,
  executionHostScope: ExecutionHostScope,
  {
    sort,
    submitted,
    allAgentsSelected = false
  }: { sort: AiVaultSearchSort; submitted: boolean; allAgentsSelected?: boolean }
) {
  const settings = useAppStoreKey('settings', (settings) => settings?.aiVaultSearch)
  const policy = resolveAiVaultSearchSettings({ aiVaultSearch: settings })
  const host = parseExecutionHostId(executionHostScope)?.id ?? null
  const scope: ExecutionHostScope | null =
    executionHostScope === ALL_EXECUTION_HOSTS_SCOPE ? ALL_EXECUTION_HOSTS_SCOPE : host
  const trimmed = query.trim()
  const hasQuery = trimmed.length > 0
  const needsLocalConsent =
    executionHostScope === 'local' && !isWebClientLocation() && !policy.enabled
  const policyKey = JSON.stringify(policy)
  const [undebouncedFor, setUndebouncedFor] = useState(() =>
    submitted && !needsLocalConsent && scope ? { scope, policyKey } : null
  )
  // Edits and policy changes (which can reopen the index) keep the normal debounce.
  if (
    undebouncedFor &&
    (!submitted || undebouncedFor.scope !== scope || undebouncedFor.policyKey !== policyKey)
  ) {
    setUndebouncedFor(null)
  }
  // A client cannot enable another host’s index; fall back to title filtering when it reports search off (#22453).
  const [titleOnlyScope, setTitleOnlyScope] = useState<ExecutionHostScope | null>(null)
  const titleOnly =
    scope !== null && scope !== ALL_EXECUTION_HOSTS_SCOPE && titleOnlyScope === scope
  const searching = hasQuery && !needsLocalConsent && !titleOnly
  // Background history scans rebuild the agents array with identical contents; keep request identity stable.
  const agentsKey = [...new Set(agents)].toSorted().join('\0')
  const stableAgents = useMemo<AiVaultAgent[]>(
    () => (agentsKey ? agentsKey.split('\0') : []),
    [agentsKey]
  )
  // Callers must memoize within; new objects restart the search before it can settle.
  const request = useMemo(() => {
    if (!(searching && scope && stableAgents.length > 0)) {
      return null
    }
    // Tab names live on this client only, so it tells the host which sessions they match.
    const namedSessions = terminalSessionsNamed(trimmed, host, stableAgents)
    const filters = {
      ...(allAgentsSelected ? {} : { agents: [...stableAgents] }),
      ...(sort === 'relevance' ? {} : { sort })
    }
    return {
      query: trimmed,
      ...(Object.keys(filters).length > 0 ? { filters } : {}),
      ...(within ? { within } : {}),
      ...(namedSessions.length > 0 ? { namedSessions } : {})
    }
  }, [searching, scope, stableAgents, allAgentsSelected, trimmed, within, sort, host])
  const search = useAiVaultSearch(request, scope, policyKey, undebouncedFor ? 0 : undefined)
  const hostSearchOff =
    search.response?.kind === 'unavailable' &&
    TITLE_ONLY_UNAVAILABLE_REASONS.has(search.response.reason)
  // Latch title-only mode during render to skip a second commit per unavailable response.
  const [titleOnlyCheckedFor, setTitleOnlyCheckedFor] = useState<{
    hostSearchOff: boolean
    scope: typeof scope
  } | null>(null)
  if (titleOnlyCheckedFor?.hostSearchOff !== hostSearchOff || titleOnlyCheckedFor.scope !== scope) {
    setTitleOnlyCheckedFor({ hostSearchOff, scope })
    if (hostSearchOff && scope !== ALL_EXECUTION_HOSTS_SCOPE) {
      setTitleOnlyScope(scope)
    }
  }
  const sessions = useMemo(
    () => search.hits.map((hit) => aiVaultSearchHitToSession(hit, hitExecutionHostId(hit, host))),
    [search.hits, host]
  )
  const searchHits = useMemo(
    () => new Map(sessions.map((session, index) => [session.id, search.hits[index]])),
    [sessions, search.hits]
  )
  return {
    ...search,
    onDeleted: (session: AiVaultSession) => {
      const hit = searchHits.get(session.id)
      if (hit) {
        search.removeHit(hit)
      }
    },
    sessions,
    searchHits,
    searching,
    hasQuery,
    needsLocalConsent,
    titleOnly: hasQuery && titleOnly,
    host
  }
}
