import { useEffect, useMemo, useState } from 'react'
import {
  AI_VAULT_SCOPE_PATHS_MAX_COUNT,
  type AiVaultAgent,
  type AiVaultScope
} from '../../../src/shared/ai-vault/contracts/ai-vault-types'
import {
  AiVaultSearchRequestSchema,
  AiVaultSearchResponseSchema,
  AiVaultSearchStatusSchema
} from '../../../src/shared/ai-vault/search/ai-vault-search-contract'
import { createSessionSearchClient } from '../../../src/shared/ai-vault/search/ai-vault-search-client'
import type { AiVaultSearchHit } from '../../../src/shared/ai-vault/search/ai-vault-search-types'
import { isAiVaultSessionFilterQueryTooLarge } from '../../../src/shared/ai-vault/session-display/ai-vault-session-filters'
import { defineRpcOperation, runRpcOperation } from '../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../transport/rpc/rpc-operation-result-reader'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'

const searchSessions = defineRpcOperation({
  name: 'aiVault.history-search',
  method: 'aiVault.searchSessions',
  acceptance: 'require-result-or-throw-message',
  barrier: 'on-settle',
  read: rpcResultVariant('session-search', AiVaultSearchResponseSchema)
})
const searchStatus = defineRpcOperation({
  name: 'aiVault.history-search-status',
  method: 'aiVault.searchStatus',
  acceptance: 'require-result-or-throw-message',
  barrier: 'on-settle',
  read: rpcResultVariant('session-search-status', AiVaultSearchStatusSchema)
})

type SearchResult =
  | { kind: 'results'; hits: AiVaultSearchHit[]; hasMore: boolean }
  | { kind: 'fallback' }
  | { kind: 'error' }

export function useMobileAgentHistorySearch({
  client,
  enabled,
  query,
  scope,
  scopeFilterPaths,
  agents
}: {
  client: RpcClient | null
  enabled: boolean
  query: string
  scope: AiVaultScope
  scopeFilterPaths: readonly string[]
  agents: readonly AiVaultAgent[]
}) {
  const [attempt, setAttempt] = useState(0)
  const term = query.trim()
  const request = useMemo(
    () => ({ client, enabled, term, scope, scopeFilterPaths, agents, attempt }),
    [client, enabled, term, scope, scopeFilterPaths, agents, attempt]
  )
  const [settled, setSettled] = useState<{ request: typeof request; result: SearchResult } | null>(
    null
  )
  const active =
    enabled &&
    Boolean(client && term) &&
    agents.length > 0 &&
    !isAiVaultSessionFilterQueryTooLarge(term)
  const missingScope = scope !== 'all' && scopeFilterPaths.length === 0

  useEffect(() => {
    if (!active || missingScope || !request.client) {
      return
    }
    const rpc = request.client
    const controller = new AbortController()
    const options = { signal: controller.signal, failWhenDisconnected: true }
    const search = createSessionSearchClient(
      (method, params) =>
        method === 'aiVault.searchSessions'
          ? runRpcOperation(rpc, searchSessions, AiVaultSearchRequestSchema.parse(params), options)
          : runRpcOperation(rpc, searchStatus, {}, options),
      'relay'
    )
    const publish = (result: SearchResult) => {
      if (!controller.signal.aborted) {
        setSettled({ request, result })
      }
    }
    const timer = setTimeout(() => {
      void search
        .searchSessions({
          query: request.term,
          limit: 50,
          filters: {
            agents: [...request.agents],
            ...(request.scope === 'all'
              ? {}
              : { scopePaths: request.scopeFilterPaths.slice(0, AI_VAULT_SCOPE_PATHS_MAX_COUNT) })
          }
        })
        .then((result) => {
          if (result.kind === 'results') {
            publish({ kind: 'results', hits: result.hits, hasMore: result.page.hasMore })
          } else {
            publish({
              kind:
                result.kind === 'unavailable' && result.reason !== 'not-ready'
                  ? 'fallback'
                  : 'error'
            })
          }
        })
        .catch(() => publish({ kind: 'error' }))
    }, 250)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [active, missingScope, request])

  const state: SearchResult | { kind: 'idle' | 'loading' } = !active
    ? { kind: 'idle' }
    : missingScope
      ? { kind: 'fallback' }
      : settled?.request === request
        ? settled.result
        : { kind: 'loading' }
  return { state, retry: () => setAttempt((value) => value + 1) }
}
