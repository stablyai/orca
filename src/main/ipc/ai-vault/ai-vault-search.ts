import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import {
  searchSessionService,
  sessionSearchServiceStatus
} from '../../ai-vault-search/session-search-service-registry'
import {
  createSessionSearchClient,
  isUnknownSessionSearchMethod,
  unavailableSessionSearchStatus
} from '../../../shared/ai-vault/search/ai-vault-search-client'
import {
  AiVaultSearchRequestSchema,
  AiVaultSearchResponseSchema,
  AiVaultSearchStatusSchema,
  AiVaultSetSearchEnabledParamsSchema
} from '../../../shared/ai-vault/search/ai-vault-search-contract'
import type {
  AiVaultSearchRequest,
  AiVaultSearchResponse,
  AiVaultSearchStatus
} from '../../../shared/ai-vault/search/ai-vault-search-types'
import {
  ALL_EXECUTION_HOSTS_SCOPE,
  LOCAL_EXECUTION_HOST_ID,
  parseRoutableExecutionHostId,
  type ParsedExecutionHost
} from '../../../shared/execution-host/execution-host'
import { historySourceToken } from '../../ai-vault/listing/ai-vault-history-source'
import { aiVaultSessionListCacheGeneration } from '../../ai-vault/listing/cached-session-list'
import { clearSessionSearchInService } from '../../ai-vault/scan-service/session-scanner-service-spawn'
import { searchAllExecutionHosts, type SessionSearchHostLeg } from './ai-vault-search-all-hosts'
import { getActiveRuntimeAiVaultHostInfosResult } from './ai-vault'
import { AI_VAULT_ALL_HOST_TIMEOUT_MS } from './ai-vault-all-host-timeouts'
import {
  OPENS_EVERY_STRUCTURED_CHAT,
  searchWithStructuredOwners
} from '../../ai-vault/structured-sessions/structured-session-ownership'
import { englishTranslate } from '../../../shared/i18n/english-translate'
import { getRuntimeDesktopSurface } from '../../runtime/construction/runtime-desktop-surface'

export type RuntimeSessionSearchCall = (
  environmentId: string,
  method: string,
  params: Record<string, unknown>
) => Promise<unknown>

export type AiVaultSearchHandlerOptions = {
  callRuntimeSearch?: RuntimeSessionSearchCall
  ensureStructuredSessionOwnership?: () => Promise<void>
}

// Consent is written where the index lives: locally through settings, never here.
const LOCAL_ENABLE_MESSAGE =
  'Local Agent Session History indexing is changed through Settings, not this channel.'
const SSH_ENABLE_MESSAGE = 'unsupported'
/** Exact text, not a class: the renderer maps this one message to its own copy. */
const HOST_TOO_OLD_MESSAGE = 'host-too-old'
const scopeSchema = lazyZodSchema(() => z.string().min(1).optional())

let handlerOptions: AiVaultSearchHandlerOptions = {}

export function registerAiVaultSearchHandlers(
  options: AiVaultSearchHandlerOptions,
  ipc: IpcHandleRegistrar
): void {
  handlerOptions = options
  // Async so a refused scope reaches the renderer as a rejection, like every other parse failure.
  ipc.handle('aiVault:searchSessions', async (_event, raw: unknown, rawScope?: unknown) => {
    const request = AiVaultSearchRequestSchema.parse(raw)
    const historyGeneration = aiVaultSessionListCacheGeneration()
    // Only the desktop fans out: a runtime or CLI caller would make it two hops.
    const response =
      scopeSchema.parse(rawScope) === ALL_EXECUTION_HOSTS_SCOPE
        ? await searchAllExecutionHosts(request, await allExecutionHostLegs())
        : await searchByExecutionHostScope(request, requestedSearchScope(rawScope))
    const result = AiVaultSearchResponseSchema.parse(response)
    if (result.kind === 'results') {
      for (const hit of result.hits) {
        if (
          (!hit.executionHostId || hit.executionHostId === LOCAL_EXECUTION_HOST_ID) &&
          hit.source.presence === 'present' &&
          hit.source.filePath
        ) {
          Object.assign(hit, {
            historyToken: historySourceToken(historyGeneration, hit, hit.source.filePath)
          })
        }
      }
    }
    return result
  })
  ipc.handle('aiVault:searchStatus', async (_event, rawScope?: unknown) => {
    const scope = requestedSearchScope(rawScope)
    return AiVaultSearchStatusSchema.parse(await statusByExecutionHost(scope))
  })
  ipc.handle('aiVault:setSearchEnabled', async (_event, rawScope: unknown, rawEnabled: unknown) => {
    const { enabled } = AiVaultSetSearchEnabledParamsSchema.parse({ enabled: rawEnabled })
    return setSearchEnabledByExecutionHost(requestedSearchScope(rawScope), enabled)
  })
  ipc.handle('aiVault:clearSearchIndex', () => clearSessionSearchInService())
}

/** Only paired runtimes support toggling here; local consent belongs to Settings and SSH has no setter. */
async function setSearchEnabledByExecutionHost(
  scope: ParsedExecutionHost,
  enabled: boolean
): Promise<AiVaultSearchStatus> {
  if (scope.kind === 'local') {
    throw new Error(LOCAL_ENABLE_MESSAGE)
  }
  if (scope.kind === 'ssh') {
    throw new Error(SSH_ENABLE_MESSAGE)
  }
  const call = handlerOptions.callRuntimeSearch
  if (!call) {
    throw new Error(HOST_TOO_OLD_MESSAGE)
  }
  const { environmentId } = scope
  try {
    return AiVaultSearchStatusSchema.parse(
      await call(environmentId, 'aiVault.setSearchEnabled', { enabled })
    )
  } catch (error) {
    // An old host has no such method; every other refusal is the host's own answer.
    if (isUnknownSessionSearchMethod(error)) {
      throw new Error(HOST_TOO_OLD_MESSAGE)
    }
    throw error
  }
}

/** Reject malformed host IDs; list-scope normalization to all would search unintended hosts. */
function requestedSearchScope(raw: unknown): ParsedExecutionHost {
  const value = scopeSchema.parse(raw)
  if (value === undefined) {
    return { kind: 'local', id: LOCAL_EXECUTION_HOST_ID }
  }
  const parsed = parseRoutableExecutionHostId(value)
  if (!parsed) {
    const translate = getRuntimeDesktopSurface().translateNotification ?? englishTranslate
    throw new Error(
      translate(
        'auto.web.webPreloadApi.aiVaultUnavailableForHost',
        'Agent Session History is not available for this execution host.'
      )
    )
  }
  return parsed
}

async function searchByExecutionHostScope(
  request: AiVaultSearchRequest,
  scope: ParsedExecutionHost
): Promise<AiVaultSearchResponse> {
  if (scope.kind === 'local') {
    return searchLocalSessions(request)
  }
  const client = remoteSearchClient(scope, handlerOptions.callRuntimeSearch)
  if (!client) {
    return { kind: 'unavailable', reason: 'no-service' }
  }
  const response = await client.searchSessions(request)
  // This desktop owns which remote host was addressed.
  return response.kind === 'results'
    ? { ...response, hits: response.hits.map((hit) => ({ ...hit, executionHostId: scope.id })) }
    : response
}

async function searchLocalSessions(request: AiVaultSearchRequest): Promise<AiVaultSearchResponse> {
  return searchWithStructuredOwners(
    (chatNamed) => searchSessionService(request, 'ipc', undefined, { chatNamed }),
    {
      query: request.titles === false ? undefined : request.query,
      ensureHost: handlerOptions.ensureStructuredSessionOwnership,
      opensChat: OPENS_EVERY_STRUCTURED_CHAT
    }
  )
}

/** One leg per list-visible host; broken enumeration loses only its own host class. */
async function allExecutionHostLegs(): Promise<SessionSearchHostLeg[]> {
  const localLeg: SessionSearchHostLeg = {
    executionHostId: LOCAL_EXECUTION_HOST_ID,
    search: searchLocalSessions
  }
  const runtimeLegs = (await getActiveRuntimeAiVaultHostInfosResult()).hostInfos.map((hostInfo) =>
    remoteHostLeg({
      kind: 'runtime',
      id: hostInfo.executionHostId,
      environmentId: hostInfo.environmentId
    })
  )
  return [localLeg, ...runtimeLegs]
}

function remoteHostLeg(host: ParsedExecutionHost): SessionSearchHostLeg {
  const client = remoteSearchClient(host, handlerOptions.callRuntimeSearch)
  return {
    executionHostId: host.id,
    timeoutMs: AI_VAULT_ALL_HOST_TIMEOUT_MS.search,
    search: (request) =>
      client
        ? client.searchSessions(request)
        : Promise.resolve({ kind: 'unavailable', reason: 'no-service' })
  }
}

async function statusByExecutionHost(scope: ParsedExecutionHost): Promise<AiVaultSearchStatus> {
  if (scope.kind === 'local') {
    return sessionSearchServiceStatus({}, 'ipc')
  }
  if (scope.kind === 'runtime') {
    return runtimeHostStatus(scope.environmentId)
  }
  const client = remoteSearchClient(scope, handlerOptions.callRuntimeSearch)
  return client ? client.searchStatus() : unavailableSessionSearchStatus()
}

/** Bypass the shared client: distinguish unsupported methods from a current host with indexing disabled. */
async function runtimeHostStatus(environmentId: string): Promise<AiVaultSearchStatus> {
  const call = handlerOptions.callRuntimeSearch
  if (!call) {
    return unavailableSessionSearchStatus()
  }
  try {
    return AiVaultSearchStatusSchema.parse(await call(environmentId, 'aiVault.searchStatus', {}))
  } catch (error) {
    if (isUnknownSessionSearchMethod(error)) {
      throw new Error(HOST_TOO_OLD_MESSAGE)
    }
    throw error
  }
}

/** Null for local scope or runtimes without injected transport. */
function remoteSearchClient(
  host: ParsedExecutionHost,
  call: RuntimeSessionSearchCall | undefined
): ReturnType<typeof createSessionSearchClient> | null {
  if (host.kind === 'runtime' && call) {
    const { environmentId } = host
    // This desktop is a trusted paired client: keep the resume fields its session list already has.
    return createSessionSearchClient(
      (method, params) => call(environmentId, method, params),
      'runtime'
    )
  }
  return null
}
