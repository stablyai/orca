import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import type { HostContextLabelSources } from '../../../../src/shared/worktree/row-display/host-context-labels'
import { useHostDescriptor } from '../../host-descriptors/host-descriptor-store'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../../transport/connection/connection-state'
import { withServerHosts } from '../../worktree/execution-hosts/server-workspaces'
import { useReachableServerClients } from '../../worktree/execution-hosts/use-reachable-server-clients'
import { useServerRepos } from '../../worktree/repositories/use-server-repos'
import type { RepoSummary } from '../mobile-tasks-provider-detail-types'
import { routeTaskRepoCalls } from './task-repo-host-routing'
import { aliasTwinRepos } from './twin-repo-ids'
import type { HostRepoListResource } from './use-host-repo-list'

const NO_LABELS: ReadonlyMap<ExecutionHostId, string> = new Map()

/** Aliased against these desktop repos, which can be newer than the rendered ones. */
function withServerRepos(
  desktopRepos: readonly RepoSummary[],
  serverRepos: readonly RepoSummary[]
): RepoSummary[] {
  const desktopIds = desktopRepos.map((repo) => repo.id)
  return [...desktopRepos, ...aliasTwinRepos(desktopIds, serverRepos)]
}

export function useTaskHostRepos(args: {
  hostId: string | undefined
  desktopClient: RpcClient | null
  connState: ConnectionState
  hostCapabilities: readonly string[]
  desktopRepoList: HostRepoListResource<RepoSummary>
}) {
  const { hostId, desktopClient, connState, hostCapabilities, desktopRepoList } = args
  const { servers, serverClients } = useReachableServerClients(desktopClient, hostCapabilities)
  const [serverListGeneration, setServerListGeneration] = useState(0)
  const reposByHost = useServerRepos<RepoSummary>(
    serverClients,
    connState === 'connected',
    serverListGeneration
  )
  const desktopRepos = desktopRepoList.state.repos
  const listedServerRepos = useMemo(() => [...reposByHost.values()].flat(), [reposByHost])
  // Keyed by the ids, not the desktop array: the task lists reload whenever serverRepoList changes identity.
  const desktopTwinIds = useMemo(() => {
    const desktopIds = new Set(desktopRepos.map((repo) => repo.id))
    return listedServerRepos
      .filter((repo) => desktopIds.has(repo.id))
      .map((repo) => repo.id)
      .join('\n')
  }, [desktopRepos, listedServerRepos])
  const serverRepoList = useMemo(
    () => aliasTwinRepos(desktopTwinIds.split('\n'), listedServerRepos),
    [desktopTwinIds, listedServerRepos]
  )
  const desktopPlatform = useHostDescriptor(hostId)?.platform ?? null
  const repoHostLabels = useMemo<HostContextLabelSources | null>(
    () =>
      serverRepoList.length === 0
        ? null
        : {
            hostLabelById: withServerHosts(NO_LABELS, servers ?? [], (host) => host.label),
            hostPlatform: desktopPlatform
          },
    [desktopPlatform, serverRepoList, servers]
  )
  const repos = useMemo(
    () => (serverRepoList.length === 0 ? desktopRepos : [...desktopRepos, ...serverRepoList]),
    [desktopRepos, serverRepoList]
  )

  // A call can follow list arrival before React commits state; expose the latest list through a ref.
  const serverReposRef = useRef(listedServerRepos)
  useLayoutEffect(() => {
    serverReposRef.current = listedServerRepos
  }, [listedServerRepos])
  const { current: currentDesktopRepos, ensureLoaded, reload } = desktopRepoList
  const client = useMemo(
    () =>
      desktopClient &&
      routeTaskRepoCalls(desktopClient, () => [
        ...currentDesktopRepos(),
        ...serverReposRef.current
      ]),
    [currentDesktopRepos, desktopClient]
  )

  const repoListEnsureLoaded = useCallback(
    async () => withServerRepos(await ensureLoaded(), serverReposRef.current),
    [ensureLoaded]
  )
  const repoListReload = useCallback(async () => {
    setServerListGeneration((generation) => generation + 1)
    return withServerRepos(await reload(), serverReposRef.current)
  }, [reload])

  return {
    client,
    repos,
    serverRepoList,
    repoListEnsureLoaded,
    repoListReload,
    repoHostLabels
  }
}
