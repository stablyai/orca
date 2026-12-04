// What the MCP servers screens read from the host: its list, the servers in its agents' own settings,
// its installed agents and workspaces, and the CLI's check of servers Orca doesn't sign in to. The
// list re-reads on the host's notice, on focus and after every change, since a relayed host's
// notice may not reach the phone.
import { newMcpProblemsRequestId } from '../../../src/shared/agent-session/view/agent-session-mcp-server-presentation'
import { subscribeSharedClientEvents } from '../transport/connection/shared-client-events'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useFocusEffect } from 'expo-router'
import type { BotToolProblem } from '../../../src/shared/bot-tools'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import { getRuntimePathBasename } from '../../../src/shared/file-access/cross-platform-path'
import { MCP_SERVER_AGENTS, normalizeMcpAgentId } from '../../../src/shared/mcp-servers/mcp-servers'
import { hostRepoCatalogQuery, NO_HOST_LIST_INPUT } from '../host-screen/catalog/host-list-queries'
import { defineHostQuery, useHostQuery } from '../query/host-query'
import { hostQueryKey } from '../query/host-query-key'
import { refetchHostQueryAfterInFlight } from '../query/host-event-router'
import { mcpServersQuery, useShownCheckBasis } from './mcp-check-basis'
import { preflightDetectAgentsRead } from '../session/agent-launch/mobile-agent-detection-operations'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import {
  isMcpMethodNotYet,
  mcpFolderWorkspacesRead,
  mcpServerProblemsCancel,
  mcpServerProblemsRead,
  mcpServersDiscoverRead,
  type PhoneMcpServer,
  type PhoneMcpServerList
} from './mcp-server-operations'

// Null: the host can't list them yet (a later Orca adds it), so the section stays hidden.
const discoveredQuery = defineHostQuery({
  family: 'mcpServers.discover',
  fetch: async (client) => {
    try {
      return mcpServersDiscoverRead.interpret(await mcpServersDiscoverRead.request(client, {}))
        .servers
    } catch (error) {
      if (isMcpMethodNotYet(error)) {
        return null
      }
      throw error
    }
  },
  staleTime: 0,
  gcTime: 5 * 60_000,
  signal: { events: ['mcpServersChanged'] }
})

// Installs rarely change; the new-tab picker reads them as rarely. Servers apply to the agents in
// the configured Windows Agent runtime, as on desktop; older hosts ignore the flag (native).
const agentsQuery = defineHostQuery({
  family: 'mcpServers.agents',
  fetch: async (client) => {
    const detected = new Set(
      preflightDetectAgentsRead
        .interpret(
          await preflightDetectAgentsRead.request(client, { configuredWindowsRuntime: true })
        )
        .filter((agent): agent is string => typeof agent === 'string')
        .map(normalizeMcpAgentId)
    )
    return MCP_SERVER_AGENTS.filter((agent) => detected.has(agent))
  },
  staleTime: 10 * 60_000,
  gcTime: 30 * 60_000
})

// A folder workspace made on the desktop is announced as a repos change.
const foldersQuery = defineHostQuery({
  family: 'mcpServers.folders',
  fetch: async (client) =>
    mcpFolderWorkspacesRead.interpret(await mcpFolderWorkspacesRead.request(client))
      .folderWorkspaces,
  staleTime: 60_000,
  gcTime: 5 * 60_000,
  signal: { events: ['reposChanged'] }
})

/** A workspace a server can be limited to: a repo by its id, a folder as `folder:<id>`. */
export type McpWorkspace = { key: string; name: string; folder: boolean }

export function useMcpServersData(
  hostId: string,
  client: RpcClient | null,
  enabled: boolean,
  options?: { executionHost?: ExecutionHostId; online?: boolean }
) {
  const host = { hostId, client }
  const queryClient = useQueryClient()
  const exec = options?.executionHost ?? LOCAL_EXECUTION_HOST_ID
  const target = useMemo(() => ({ exec }), [exec])
  const online = options?.online ?? true
  const queryOptions = { enabled }
  const list = useHostQuery(mcpServersQuery, host, target, NO_HOST_LIST_INPUT, queryOptions)
  const discovered = useHostQuery(discoveredQuery, host, target, NO_HOST_LIST_INPUT, queryOptions)
  const agents = useHostQuery(agentsQuery, host, target, NO_HOST_LIST_INPUT, queryOptions)
  const repos = useHostQuery(hostRepoCatalogQuery, host, target, NO_HOST_LIST_INPUT, queryOptions)
  const folders = useHostQuery(foldersQuery, host, target, NO_HOST_LIST_INPUT, queryOptions)
  const [problemsRefresh, setProblemsRefresh] = useState(0)

  const { refetch: refetchList } = list
  const { refetch: refetchDiscovered } = discovered
  const { refetch: refetchAgents } = agents
  const { refetch: refetchRepos } = repos
  const { refetch: refetchFolders } = folders
  // A host without the capability is never asked, even on focus.
  const reread = useCallback(
    async (force = false) => {
      if (!enabled) {
        return
      }
      const reads: Promise<unknown>[] = [
        // Joins a read already out (the mount's, or the host's notice) instead of sending another.
        refetchList({ cancelRefetch: false }),
        refetchDiscovered({ cancelRefetch: false })
      ]
      // A failed read (a stopped WSL distro or transient catalog error) is retried on focus; pull-to-refresh refreshes everything.
      const agentsKey = hostQueryKey(hostId, agentsQuery.family, target, NO_HOST_LIST_INPUT)
      if (force || queryClient.getQueryState(agentsKey)?.status === 'error') {
        reads.push(refetchAgents({ cancelRefetch: false }))
      }
      const reposKey = hostQueryKey(hostId, hostRepoCatalogQuery.family, target, NO_HOST_LIST_INPUT)
      if (force || queryClient.getQueryState(reposKey)?.status === 'error') {
        reads.push(refetchRepos({ cancelRefetch: false }))
      }
      const foldersKey = hostQueryKey(hostId, foldersQuery.family, target, NO_HOST_LIST_INPUT)
      if (force || queryClient.getQueryState(foldersKey)?.status === 'error') {
        reads.push(refetchFolders({ cancelRefetch: false }))
      }
      if (force) {
        setProblemsRefresh((count) => count + 1)
      }
      await Promise.allSettled(reads)
    },
    [
      enabled,
      refetchList,
      refetchDiscovered,
      queryClient,
      hostId,
      target,
      refetchAgents,
      refetchRepos,
      refetchFolders
    ]
  )
  useFocusEffect(
    useCallback(() => {
      void reread()
    }, [reread])
  )

  const scheduleRefetch = useCallback(() => {
    // A read already out may predate this change, so read again once it lands, never join it.
    for (const family of [mcpServersQuery.family, discoveredQuery.family]) {
      const query = queryClient.getQueryCache().find({
        queryKey: hostQueryKey(hostId, family, target, NO_HOST_LIST_INPUT),
        exact: true
      })
      if (query) {
        refetchHostQueryAfterInFlight(queryClient, query)
      }
    }
  }, [hostId, queryClient, target])

  /** A change's answer shows at once; the re-read after it catches what else changed. */
  const applyServer = useCallback(
    (server: PhoneMcpServer | null, removedId?: string) => {
      const key = hostQueryKey(hostId, mcpServersQuery.family, target, NO_HOST_LIST_INPUT)
      queryClient.setQueryData<PhoneMcpServerList>(key, (held) => {
        if (!held) {
          return held
        }
        const rest = held.servers.filter((entry) => entry.id !== (server?.id ?? removedId))
        const at = held.servers.findIndex((entry) => entry.id === server?.id)
        const servers = server
          ? at === -1
            ? [...rest, server]
            : held.servers.map((entry) => (entry.id === server.id ? server : entry))
          : rest
        return { ...held, servers }
      })
      scheduleRefetch()
    },
    [hostId, queryClient, scheduleRefetch, target]
  )

  /** Multi-server paste adds several entries at once; insert/update all of them in cache. */
  const applyServers = useCallback(
    (added: readonly PhoneMcpServer[]) => {
      if (added.length === 0) {
        return
      }
      const key = hostQueryKey(hostId, mcpServersQuery.family, target, NO_HOST_LIST_INPUT)
      queryClient.setQueryData<PhoneMcpServerList>(key, (held) => {
        if (!held) {
          return held
        }
        let servers = held.servers
        for (const server of added) {
          const at = servers.findIndex((entry) => entry.id === server.id)
          servers =
            at === -1
              ? [...servers, server]
              : servers.map((entry) => (entry.id === server.id ? server : entry))
        }
        return { ...held, servers }
      })
      scheduleRefetch()
    },
    [hostId, queryClient, scheduleRefetch, target]
  )

  /** Immediately reflects an agent-file consent change so follow-up taps don't re-prompt. */
  const applyAgentFiles = useCallback(
    (agentFiles: PhoneMcpServerList['agentFiles']) => {
      const key = hostQueryKey(hostId, mcpServersQuery.family, target, NO_HOST_LIST_INPUT)
      queryClient.setQueryData<PhoneMcpServerList>(key, (held) =>
        held ? { ...held, agentFiles } : held
      )
    },
    [hostId, queryClient, target]
  )

  const workspaces = useMemo((): McpWorkspace[] => {
    const local = (repos.data?.catalog ?? []).filter(
      (repo) => getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID
    )
    return [
      ...local.map((repo) => ({ key: repo.id, name: repo.displayName, folder: false })),
      ...(folders.data ?? [])
        .filter((folder) => !folder.connectionId && !folder.executionHostId && !folder.isArchived)
        .map((folder) => ({
          key: `folder:${folder.id}`,
          name: folder.name || getRuntimePathBasename(folder.folderPath),
          folder: true
        }))
    ]
  }, [repos.data, folders.data])

  // Both catalogs must succeed before "Workspaces added later" or subtitle filtering treats the list as complete.
  const workspacesLoaded = repos.isSuccess && folders.isSuccess
  const problems = useMcpServerProblems(
    hostId,
    client,
    list.data?.servers ?? null,
    online,
    problemsRefresh
  )

  return {
    list: list.data ?? null,
    listUpdatedAt: list.dataUpdatedAt > 0 ? list.dataUpdatedAt : null,
    listError: list.error,
    loading: list.isPending,
    discovered: discovered.data ?? null,
    agents: agents.data ?? null,
    agentsFailed: agents.isError,
    workspaces,
    workspacesLoaded,
    problems,
    reread,
    applyServer,
    applyServers,
    applyAgentFiles
  }
}

const NO_SHOWN_PROBLEMS: Readonly<Record<string, BotToolProblem>> = {}

/** The CLI's check, which starts the servers, so it runs once the page lists them and stops when it closes. */
function useMcpServerProblems(
  hostId: string,
  client: RpcClient | null,
  servers: readonly PhoneMcpServer[] | null,
  online: boolean,
  refreshCount: number
): Readonly<Record<string, BotToolProblem>> {
  const [loaded, setLoaded] = useState<{
    signature: string
    problems: Readonly<Record<string, BotToolProblem>>
  }>({ signature: '', problems: NO_SHOWN_PROBLEMS })
  const { answered, stale } = useShownCheckBasis(hostId, client)
  // Checked again when a server comes, goes, or changes connection details (not on switches).
  const signature = servers
    ?.filter((server) => !server.signIn)
    .map((server) => `${server.id}\u0001${server.transport}\u0001${server.detail}`)
    .join('\0')
  const runKey = signature ? `${signature}\u0002${refreshCount}` : ''
  const succeeded = useRef<{ client: RpcClient; runKey: string } | null>(null)
  useEffect(() => {
    if (
      !client ||
      !online ||
      !runKey ||
      (succeeded.current?.client === client && succeeded.current.runKey === runKey)
    ) {
      return undefined
    }
    let live = true
    // Its own request: letting go of it leaves a tray's or another page's check running.
    const requestId = newMcpProblemsRequestId()
    void mcpServerProblemsRead
      .request(client, { requestId }, { timeoutMs: 120_000 })
      .then((reply) => {
        if (live) {
          const answer = mcpServerProblemsRead.interpret(reply)
          succeeded.current = { client, runKey }
          setLoaded({
            signature: signature ?? '',
            problems: answer.problems
          })
          answered(answer.checkBasis)
        }
      })
      // Leave succeeded unset so reconnecting (online) retries a failed read.
      .catch(() => {})
    // The list or its agents' Arguments changed: the check no longer says how they are now.
    // A reconnect's replayed ready stands for notices missed meanwhile, so it counts as one.
    const stopListening = subscribeSharedClientEvents(client, (event) => {
      const missedNotices = event.type === 'ready' && 'replayed' in event && event.replayed === true
      if ((event.type === 'mcpServersChanged' || missedNotices) && live) {
        live = false
        succeeded.current = null
        setLoaded({ signature: '', problems: {} })
      }
    })
    return () => {
      live = false
      stopListening()
      void mcpServerProblemsCancel.request(client, { requestId }).catch(() => {})
    }
  }, [client, online, runKey, signature, answered])
  return stale
    ? NO_SHOWN_PROBLEMS
    : signature && loaded.signature === signature
      ? loaded.problems
      : NO_SHOWN_PROBLEMS
}
