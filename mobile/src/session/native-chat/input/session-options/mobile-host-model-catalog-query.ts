import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import type { AgentSessionModelCatalogResult } from '#shared/agent-session/agent-session-wire'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import {
  hostReadsSavedModelCatalogsOnly,
  selectHostModelCatalogSnapshot,
  withHostModelCatalogAnswer,
  type HostModelCatalogSnapshot
} from '#shared/agent-session/options/model-catalog/host-model-catalog-snapshot-rules'
import { joinHostModelListingWait } from '#shared/agent-session/options/model-catalog/host-model-listing-waits'
import { usesModelSpecificAcpEfforts } from '#shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import { optionCatalogAgent } from '#shared/agent-session/options/option-catalog-agent'
import { defineHostQuery, useHostQueries, useHostQuery } from '../../../../query/host-query'
import { hostQueryKey } from '../../../../query/host-query-key'
import { useWorkspaceExecutionHost } from '../../../../navigation/workspace-execution-host'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { readRuntimeStatusProbe } from '../../../../transport/connection/runtime-status-probe'
import { callAgentSession } from '../../agent-session/mobile-structured-agent-session-rpc'
import type { HostModelCatalogCache } from './use-mobile-host-model-catalog-upgrade'

// Past the host's own 30s picker wait so a cold listing finishes rather than timing out.
const LISTING_WAIT_TIMEOUT_MS = 45_000

// The host's account-level lists per agent, which a chat's first frame shows before its own read answers.
const hostModelCatalogQuery = defineHostQuery({
  family: 'agentSession.modelCatalog',
  // savedOnly answers from the host's saved lists without starting the agent's CLI.
  fetch: async (
    client,
    _target,
    { agent }: { agent: string },
    previous: HostModelCatalogSnapshot | null | undefined
  ) =>
    withHostModelCatalogAnswer(
      previous ?? undefined,
      null,
      await callAgentSession(client, 'agentSession.modelCatalog', {
        agent: optionCatalogAgent(agent),
        savedOnly: true
      })
    ) ?? null,
  staleTime: 10 * 60_000,
  gcTime: 30 * 60_000
})

function recordAccountCatalogAnswer(
  queryClient: QueryClient,
  hostId: string,
  exec: ExecutionHostId,
  agent: string,
  catalog: AgentSessionModelCatalogResult
): void {
  const queryKey = hostQueryKey(hostId, hostModelCatalogQuery.family, { exec }, { agent })
  const held = queryClient.getQueryData<HostModelCatalogSnapshot | null>(queryKey) ?? undefined
  const next = withHostModelCatalogAnswer(held, null, catalog)
  const changed = (next ?? null) !== (held ?? null)
  if (changed) {
    queryClient.setQueryData<HostModelCatalogSnapshot | null>(queryKey, next ?? null)
  }
  // A saved-only preload sent before this live answer is older; cancel it on any definitive answer
  // (including one that retires the catalog) or when a provisional answer populates an empty cache.
  if (
    (!catalog.listingInProgress || (changed && Boolean(next?.account))) &&
    queryClient.isFetching({ queryKey, exact: true }) > 0
  ) {
    void queryClient.cancelQueries({ queryKey, exact: true }, { silent: true })
  }
}

/** One chat agent's lists in this world: preloaded saved-only when the host can answer without its CLI. */
export function useHostModelCatalogCache(args: {
  hostId: string | undefined
  client: RpcClient | null
  agent: string | null
  enabled: boolean
}): HostModelCatalogCache | null {
  const { hostId, client, enabled } = args
  const agent = args.agent ? optionCatalogAgent(args.agent) : null
  const queryClient = useQueryClient()
  const exec = useWorkspaceExecutionHost() ?? 'local'
  // Older hosts list (start the CLI) when nothing is saved, so only hosts that read saved-only are preloaded.
  // The session's capability probe already answered for this connection; its answer re-renders the chat.
  const preload =
    enabled &&
    !!client &&
    hostReadsSavedModelCatalogsOnly(readRuntimeStatusProbe(client)?.capabilities)
  useHostQuery(
    hostModelCatalogQuery,
    { hostId: hostId ?? '', client },
    { exec },
    { agent: agent ?? '' },
    { enabled: preload && !!hostId && !!agent, notifyOnChangeProps: [] }
  )
  return useMemo(() => {
    if (!hostId || !agent) {
      return null
    }
    const queryKey = hostQueryKey(hostId, hostModelCatalogQuery.family, { exec }, { agent })
    return {
      seed: (launch) =>
        selectHostModelCatalogSnapshot(
          queryClient.getQueryData<HostModelCatalogSnapshot | null>(queryKey) ?? undefined,
          launch
        ),
      // A new chat's answer is the account's a new chat pins, so the next chat starts from it.
      record: (worktree, catalog) => {
        const held =
          queryClient.getQueryData<HostModelCatalogSnapshot | null>(queryKey) ?? undefined
        const next = withHostModelCatalogAnswer(held, worktree, catalog)
        if (next === held) {
          return
        }
        queryClient.setQueryData<HostModelCatalogSnapshot | null>(queryKey, next ?? null)
        // A preload sent before this list is older; cancelling it keeps the list just set.
        if (
          next?.byWorktree.has(worktree) &&
          queryClient.isFetching({ queryKey, exact: true }) > 0
        ) {
          void queryClient.cancelQueries({ queryKey, exact: true }, { silent: true })
        }
      }
    }
  }, [agent, exec, hostId, queryClient])
}

type HostModelList = { catalog: AgentSessionModelCatalogResult; pending: boolean }

/** Reads one agent's live account catalog, waiting out a running listing. Returns `leave`. */
function demandHostModelCatalog(args: {
  queryClient: QueryClient
  hostId: string
  client: RpcClient
  exec: ExecutionHostId
  agent: string
  /** The one model whose own menu the host should look up. */
  selectedModel?: string
  onSettled?: () => void
}): () => void {
  const { queryClient, hostId, client, exec, agent, selectedModel, onSettled } = args
  const params = { agent, ...(selectedModel ? { selectedModel } : {}) }
  let stale = false
  let leave: (() => void) | undefined
  const settle = () => {
    if (!stale) {
      onSettled?.()
    }
  }
  const wait = () => {
    leave = joinHostModelListingWait(
      `launcher\u0000${hostId}\u0000${exec}\u0000${agent}\u0000${selectedModel ?? ''}`,
      () =>
        callAgentSession(
          client,
          'agentSession.modelCatalog',
          { ...params, waitForListing: true },
          LISTING_WAIT_TIMEOUT_MS
        ),
      (listed) => {
        if (stale) {
          return
        }
        if (listed) {
          recordAccountCatalogAnswer(queryClient, hostId, exec, agent, listed)
        }
        if (!listed?.listingInProgress) {
          settle()
        }
      },
      client
    )
  }
  void callAgentSession(client, 'agentSession.modelCatalog', params).then((catalog) => {
    if (stale) {
      return
    }
    recordAccountCatalogAnswer(queryClient, hostId, exec, agent, catalog)
    if (catalog.listingInProgress) {
      wait()
    } else {
      settle()
    }
  }, settle)
  return () => {
    stale = true
    leave?.()
  }
}

function useClientConnected(client: RpcClient | null): boolean {
  return useSyncExternalStore(
    client?.onStateChange ?? (() => () => {}),
    () => client?.getState() === 'connected'
  )
}

/** Demands the live account catalog for one active agent so cold, stale or older hosts still list its models. */
function useDemandHostModelCatalog(args: {
  hostId: string | undefined
  client: RpcClient | null
  exec: ExecutionHostId
  agent: string | undefined
  model: string | undefined
}): boolean {
  const { hostId, client, exec, agent, model } = args
  const queryClient = useQueryClient()
  const connected = useClientConnected(client)
  const demandKey =
    hostId && client && connected && agent ? `${hostId}\u0000${exec}\u0000${agent}` : null
  const [settledKey, setSettledKey] = useState<string | null>(null)
  useEffect(() => {
    if (!demandKey || !hostId || !client || !agent) {
      return
    }
    const leave = demandHostModelCatalog({
      queryClient,
      hostId,
      client,
      exec,
      agent,
      onSettled: () => setSettledKey(demandKey)
    })
    return () => {
      leave()
      setSettledKey((current) => (current === demandKey ? null : current))
    }
  }, [agent, client, demandKey, exec, hostId, queryClient])
  // Some agents tell a model's levels and sizes only once asked for that model.
  const askedModel = usesModelSpecificAcpEfforts(agent ?? '') ? model : undefined
  useEffect(() => {
    if (demandKey && hostId && client && agent && askedModel) {
      return demandHostModelCatalog({
        queryClient,
        hostId,
        client,
        exec,
        agent,
        selectedModel: askedModel
      })
    }
    return undefined
  }, [agent, askedModel, client, demandKey, exec, hostId, queryClient])
  return demandKey !== null && settledKey !== demandKey
}

/** Lists each agent a search finds with nothing saved, once until the search ends or the connection changes. */
function useDemandUnlistedCatalogs(args: {
  hostId: string | undefined
  client: RpcClient | null
  exec: ExecutionHostId
  searching: boolean
  unlisted: readonly string[]
}): void {
  const { hostId, client, exec, searching, unlisted } = args
  const queryClient = useQueryClient()
  const connected = useClientConnected(client)
  const active = searching && connected
  const [asked] = useState(() => new Map<string, () => void>())
  useEffect(
    () => () => {
      asked.forEach((leave) => leave())
      asked.clear()
    },
    [active, asked, client, exec, hostId]
  )
  useEffect(() => {
    if (!active || !hostId || !client) {
      return
    }
    for (const agent of unlisted) {
      if (!asked.has(agent)) {
        asked.set(agent, demandHostModelCatalog({ queryClient, hostId, client, exec, agent }))
      }
    }
  }, [active, asked, client, exec, hostId, queryClient, unlisted])
}

/** What a new chat with each agent could pick on one computer, in the order asked. */
export function useHostModelCatalogs(args: {
  hostId: string | undefined
  client: RpcClient | null
  exec: ExecutionHostId
  agents: readonly string[]
  /** Undefined until the computer has said whether it answers from its saved lists. */
  savedOnly: boolean | undefined
  /** Active agent whose live listing is demanded even when saved-only has nothing or is stale. */
  demandAgent?: string
  /** The model picked for it. */
  demandModel?: string
  /** A search shows every agent's models, so those with no saved list are listed too. */
  searching: boolean
}): readonly HostModelList[] {
  const { agents, savedOnly } = args
  const normalizedAgents = useMemo(() => agents.map((agent) => optionCatalogAgent(agent)), [agents])
  const inputs = useMemo(() => normalizedAgents.map((agent) => ({ agent })), [normalizedAgents])
  const demanded = args.demandAgent ? optionCatalogAgent(args.demandAgent) : undefined
  const demanding = useDemandHostModelCatalog({
    hostId: args.hostId,
    client: args.client,
    exec: args.exec,
    agent: demanded,
    model: args.demandModel
  })
  const lists = useHostQueries(
    hostModelCatalogQuery,
    { hostId: args.hostId ?? '', client: args.hostId && savedOnly ? args.client : null },
    { exec: args.exec },
    inputs,
    combineNewChatLists
  )
  // An older host can't say what it has saved, so there only the active agent is listed.
  const unlisted = useMemo(
    () =>
      savedOnly
        ? normalizedAgents.filter(
            (agent, index) =>
              agent !== demanded &&
              !lists[index]?.pending &&
              lists[index]?.catalog.origin === 'unknown'
          )
        : [],
    [demanded, lists, normalizedAgents, savedOnly]
  )
  useDemandUnlistedCatalogs({
    hostId: args.hostId,
    client: args.client,
    exec: args.exec,
    searching: args.searching,
    unlisted
  })
  return useMemo(
    () =>
      lists.map((list, index) => {
        // Keep the demanded agent pending until its live demand settles so a stale cached catalog
        // cannot drop a saved model pick before the refreshed listing arrives.
        const waitingForDemand =
          demanding && demanded !== undefined && normalizedAgents[index] === demanded
        return savedOnly === undefined || waitingForDemand ? { ...list, pending: true } : list
      }),
    [demanded, demanding, lists, normalizedAgents, savedOnly]
  )
}

function combineNewChatLists(
  results: readonly { data?: HostModelCatalogSnapshot | null; isLoading: boolean }[]
): HostModelList[] {
  return results.map(({ data, isLoading }) => ({
    catalog: selectHostModelCatalogSnapshot(data ?? undefined, {
      newLaunch: true,
      seedsModel: false
    }) ?? { origin: 'unknown' },
    pending: isLoading
  }))
}
