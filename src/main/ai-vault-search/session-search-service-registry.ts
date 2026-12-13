import {
  AiVaultSearchRequestSchema,
  AiVaultSearchResponseSchema,
  AiVaultSearchStatusRequestSchema,
  AiVaultSearchStatusSchema
} from '../../shared/ai-vault/search/ai-vault-search-contract'
import { unavailableSessionSearchStatus } from '../../shared/ai-vault/search/ai-vault-search-client'
import { sessionSearchScopeCatalog } from './scope/session-search-scope-catalog'
import { resolveSessionSearchScope } from './scope/session-search-scope-resolution'
import type {
  AiVaultSearchResponse,
  AiVaultSearchStatus
} from '../../shared/ai-vault/search/ai-vault-search-types'
import {
  redactForTransport,
  redactStatusForTransport,
  type SessionSearchTransport
} from '../../shared/ai-vault/search/ai-vault-search-transport'
import type { SessionSearchService } from './session-search-service'
import {
  AI_VAULT_SEARCH_NAMED_SESSIONS_MAX,
  type AiVaultSearchNamedSession
} from '../../shared/ai-vault/search/ai-vault-search-title-match'
import { AI_VAULT_AGENTS } from '../../shared/ai-vault/contracts/ai-vault-types'
import {
  hasAiVaultSearchQueryOperators,
  splitAiVaultSearchQuery
} from '../../shared/ai-vault/search/ai-vault-search-query-operators'
import { compatibleSearchAgents } from '../../shared/ai-vault/search/ai-vault-search-agent-compatibility'

let service: SessionSearchService | null = null

export function setSessionSearchService(next: SessionSearchService | null): void {
  service = next
}

export async function searchSessionService(
  raw: unknown,
  transport: SessionSearchTransport,
  freshnessTimeoutMs = 5_000,
  options?: {
    redact?: boolean
    /** This host's chats whose name matches the query, added to the caller's own. */
    chatNamed?: readonly AiVaultSearchNamedSession[]
    /** This host's moved chats and the folder each is filed under now. */
    movedChats?: () => readonly (AiVaultSearchNamedSession & { cwd: string })[]
  }
): Promise<AiVaultSearchResponse> {
  const parsed = AiVaultSearchRequestSchema.parse(raw)
  const current = service
  if (!current) {
    return { kind: 'unavailable', reason: 'no-service' }
  }
  // Let the service answer disabled/not-ready before scope errors.
  const { within, supportedAgents, supportsQoderHistory, supportsJcodeHistory, ...request } = parsed
  // Older clients reject the whole page when a hit has an unknown agent tag.
  const requestedAgents = request.filters?.agents
  const agents = requestedAgents?.length ? requestedAgents : AI_VAULT_AGENTS
  const compatibleAgents = compatibleSearchAgents(
    agents,
    transport === 'ipc'
      ? { supportedAgents: [...AI_VAULT_AGENTS] }
      : {
          // An explicit tag also proves the requesting parser understands that agent.
          supportedAgents:
            supportedAgents ?? (requestedAgents?.length ? requestedAgents : undefined),
          supportsQoderHistory,
          supportsJcodeHistory
        }
  )
  const searchedAgents = new Set<string>(compatibleAgents)
  const chatNamed = (options?.chatNamed ?? []).filter(
    // The child parser refuses the whole search over one out-of-range entry.
    ({ agent, sessionId }) =>
      agent.length <= 64 && sessionId.length <= 512 && searchedAgents.has(agent)
  )
  // Chat names take at most half the list, so neither source can crowd the other out.
  const named = [
    ...chatNamed.slice(0, AI_VAULT_SEARCH_NAMED_SESSIONS_MAX / 2),
    ...(request.namedSessions ?? [])
  ]
  const namedSessions = named.slice(0, AI_VAULT_SEARCH_NAMED_SESSIONS_MAX)
  // Names past a cap were never looked up, so the answer says it may be missing sessions.
  const namesCut =
    chatNamed.length > AI_VAULT_SEARCH_NAMED_SESSIONS_MAX / 2 || named.length > namedSessions.length
  const compatibleRequest = {
    ...request,
    ...(namedSessions.length > 0 ? { namedSessions } : {}),
    ...(compatibleAgents.length === 0 || compatibleAgents.length === agents.length
      ? {}
      : { filters: { ...request.filters, agents: compatibleAgents } })
  }
  const resolvedScope = within
    ? resolveSessionSearchScope(within, sessionSearchScopeCatalog())
    : undefined
  // A moved chat's transcript keeps its old folder; the index is told the folder it has now.
  const allMoved = (options?.movedChats?.() ?? []).filter(
    ({ agent, sessionId }) =>
      agent.length <= 64 && sessionId.length <= 512 && searchedAgents.has(agent)
  )
  const moved = allMoved
    .slice(0, AI_VAULT_SEARCH_NAMED_SESSIONS_MAX)
    .map(({ agent, sessionId, cwd }) => ({ agent, sessionId, cwd }))
  // Past the cap a moved chat can sit in the wrong folder, so an answer that filters by folder
  // (a scope, path: or repo:) says it may be missing sessions.
  const movedCut =
    allMoved.length > moved.length &&
    (resolvedScope !== undefined ||
      (request.filters?.scopePaths?.length ?? 0) > 0 ||
      hasAiVaultSearchQueryOperators(splitAiVaultSearchQuery(request.query)))
  const hostScope =
    resolvedScope?.kind === 'resolved'
      ? { ...resolvedScope, ...(moved.length > 0 ? { moved } : {}) }
      : (resolvedScope ?? (moved.length > 0 ? { kind: 'unscoped' as const, moved } : undefined))
  const retrievalScope =
    compatibleAgents.length === 0 && hostScope?.kind !== 'unknown'
      ? { kind: 'resolved' as const, paths: [''] }
      : hostScope
  const freshness =
    request.freshness === 'wait-until-current'
      ? await reconcileWithin(current, freshnessTimeoutMs)
      : false
  const result = AiVaultSearchResponseSchema.parse(
    await current.search(compatibleRequest, retrievalScope)
  )
  if (result.kind !== 'results') {
    return result
  }
  const shouldRedact = options?.redact !== false
  const { debug, ...fields } = result
  return {
    ...fields,
    ...(compatibleAgents.length === 0 ? { page: { cursor: null, hasMore: false } } : {}),
    hits: result.hits
      .filter((hit) => compatibleAgents.includes(hit.agent))
      .map((hit) => (shouldRedact ? redactForTransport(hit, transport) : hit)),
    truncated: {
      ...result.truncated,
      candidates: result.truncated.candidates || namesCut || movedCut,
      freshness: result.truncated.freshness || freshness
    },
    ...(request.debug && debug ? { debug } : {})
  }
}

export async function sessionSearchServiceStatus(
  raw: unknown,
  transport: SessionSearchTransport
): Promise<AiVaultSearchStatus> {
  AiVaultSearchStatusRequestSchema.parse(raw)
  return redactStatusForTransport(
    AiVaultSearchStatusSchema.parse({
      ...(service ? await service.status() : unavailableSessionSearchStatus()),
      supportedAgents: [...AI_VAULT_AGENTS],
      supportsQoderHistory: true,
      supportsJcodeHistory: true
    }),
    transport
  )
}

async function reconcileWithin(current: SessionSearchService, timeoutMs: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      Promise.resolve()
        .then(() => current.reconcile())
        .then(() => false),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(true), timeoutMs)
      })
    ])
  } finally {
    clearTimeout(timer)
  }
}
