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
import { readChatFolderMoves, withMovedChatFolders } from '../ai-vault/scope/moved-chat-folders'
import { isValidCustomAcpAgentId } from '#shared/acp/custom-acp-agents'
import { AI_VAULT_AGENTS } from '../../shared/ai-vault/contracts/ai-vault-types'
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
  }
): Promise<AiVaultSearchResponse> {
  const parsed = AiVaultSearchRequestSchema.parse(raw)
  const current = service
  if (!current) {
    return { kind: 'unavailable', reason: 'no-service' }
  }
  // Let the service answer disabled/not-ready before scope errors.
  const {
    within,
    supportedAgents,
    supportsQoderHistory,
    supportsJcodeHistory,
    supportsCustomAcpHistory,
    ...request
  } = parsed
  // Older clients reject the whole page when a hit has an unknown agent tag.
  const requestedAgents = request.filters?.agents
  const agents = requestedAgents?.length ? requestedAgents : AI_VAULT_AGENTS
  const allowsCustomAcp = transport === 'ipc' || supportsCustomAcpHistory === true
  const compatibleAgents = compatibleSearchAgents(
    agents,
    transport === 'ipc'
      ? { supportedAgents: [...AI_VAULT_AGENTS], supportsCustomAcpHistory: true }
      : {
          // An explicit tag also proves the requesting parser understands that agent.
          supportedAgents:
            supportedAgents ?? (requestedAgents?.length ? requestedAgents : undefined),
          supportsQoderHistory,
          supportsJcodeHistory,
          supportsCustomAcpHistory
        }
  )
  const searchedAgents = new Set<string>(compatibleAgents)
  const acceptsAgent = (agent: string): boolean =>
    searchedAgents.has(agent) ||
    (!requestedAgents?.length && allowsCustomAcp && isValidCustomAcpAgentId(agent))
  const chatNamed = (options?.chatNamed ?? []).filter(
    // The child parser refuses the whole search over one out-of-range entry.
    ({ agent, sessionId }) => agent.length <= 64 && sessionId.length <= 512 && acceptsAgent(agent)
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
  const includesUnfilteredCustomAcp = !requestedAgents?.length && allowsCustomAcp
  const compatibleRequest = {
    ...request,
    ...(namedSessions.length > 0 ? { namedSessions } : {}),
    ...(includesUnfilteredCustomAcp ||
    compatibleAgents.length === 0 ||
    compatibleAgents.length === agents.length
      ? {}
      : { filters: { ...request.filters, agents: compatibleAgents } })
  }
  const hostScope = within
    ? resolveSessionSearchScope(within, sessionSearchScopeCatalog())
    : undefined
  const retrievalScope =
    !includesUnfilteredCustomAcp && compatibleAgents.length === 0 && hostScope?.kind !== 'unknown'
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
  const found = await withMovedChatFolders(
    result.hits.filter((hit) => acceptsAgent(hit.agent)),
    await readChatFolderMoves(),
    (hit) => hit.source
  )
  const shouldRedact = options?.redact !== false
  const { debug, ...fields } = result
  return {
    ...fields,
    ...(!includesUnfilteredCustomAcp && compatibleAgents.length === 0
      ? { page: { cursor: null, hasMore: false } }
      : {}),
    hits: shouldRedact ? found.map((hit) => redactForTransport(hit, transport)) : found,
    truncated: {
      ...result.truncated,
      candidates: result.truncated.candidates || namesCut,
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
      supportsJcodeHistory: true,
      supportsCustomAcpHistory: true
    }),
    transport
  )
}

async function reconcileWithin(current: SessionSearchService, timeoutMs: number): Promise<boolean> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      Promise.resolve()
        .then(() => current.reconcile(controller.signal))
        .then(
          () => controller.signal.aborted,
          () => true
        ),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => {
          controller.abort()
          resolve(true)
        }, timeoutMs)
      })
    ])
  } finally {
    clearTimeout(timer)
  }
}
