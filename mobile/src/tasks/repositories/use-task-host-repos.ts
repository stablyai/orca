import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { HostContextLabelSources } from '#shared/worktree/row-display/host-context-labels'
import { useHostDescriptor } from '../../host-descriptors/host-descriptor-store'
import { recomputeOn } from '../../hooks/recompute-on'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useHostLabelById } from '../../new-workspace/use-host-label-by-id'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../../transport/connection/connection-state'
import { withServerHosts } from '../../worktree/execution-hosts/server-workspaces'
import { useReachableServerClients } from '../../worktree/execution-hosts/use-reachable-server-clients'
import { useServerRepos } from '../../worktree/repositories/use-server-repos'
import { getTranslatedHostContextLabel } from '../../worktree/row-presentation/worktree-host-context-labels'
import type { RepoSummary } from '../mobile-tasks-provider-detail-types'
import { routeTaskRepoCalls, taskRepoServer } from './task-repo-host-routing'
import { aliasTwinRepos, hostRepoId } from './twin-repo-ids'
import type { HostRepoListResource } from './use-host-repo-list'

const scopedLists = new WeakMap<RepoSummary[], RepoSummary[]>()

// A late server must not restart the workspace probes for a different server.
function taskRows(rows: RepoSummary[]): RepoSummary[] {
  let scoped = scopedLists.get(rows)
  if (!scoped) {
    scoped = rows.some(taskRepoServer) ? aliasTwinRepos(rows) : rows
    scopedLists.set(rows, scoped)
  }
  return scoped
}

function mergeTaskRepos(desktop: RepoSummary[], servers: RepoSummary[]): RepoSummary[] {
  const rows = taskRows(desktop)
  if (!servers.length) {
    return rows
  }
  if (rows === desktop) {
    return [...rows, ...servers]
  }
  // Replace mirrors in place. The first project owns the default GitLab inbox.
  const live = new Map(servers.map((repo) => [repo.id, repo]))
  const merged = rows.map((repo) => {
    const replacement = live.get(repo.id)
    if (!replacement || !taskRepoServer(repo)) {
      return repo
    }
    live.delete(repo.id)
    return replacement
  })
  return [...merged, ...live.values()]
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
  const listedServerRepos = useMemo(
    () => [...reposByHost.values()].flatMap(taskRows),
    [reposByHost]
  )
  // Keep the existing refresh trigger for desktop twins without reloading on unrelated changes.
  const desktopTwinIds = useMemo(() => {
    if (!listedServerRepos.length) {
      return ''
    }
    const desktopIds = new Set(taskRows(desktopRepos).map((repo) => repo.id))
    return listedServerRepos
      .filter((repo) => desktopIds.has(hostRepoId(repo.id)))
      .map((repo) => repo.id)
      .join('\n')
  }, [desktopRepos, listedServerRepos])
  const serverRepoList = useMemo(
    () => recomputeOn([desktopTwinIds], () => listedServerRepos.slice()),
    [desktopTwinIds, listedServerRepos]
  )
  const desktopPlatform = useHostDescriptor(hostId)?.platform ?? null
  const hostLabelById = useHostLabelById(
    desktopClient,
    connState === 'connected' && serverRepoList.length > 0,
    hostId ?? ''
  )
  const t = useMobileTranslation()
  const repoHostLabels = useMemo<HostContextLabelSources | null>(
    () =>
      serverRepoList.length === 0
        ? null
        : {
            hostLabelById: withServerHosts(
              new Map([
                [
                  LOCAL_EXECUTION_HOST_ID,
                  getTranslatedHostContextLabel(
                    LOCAL_EXECUTION_HOST_ID,
                    { hostLabelById, hostPlatform: desktopPlatform },
                    t
                  )
                ]
              ]),
              servers ?? [],
              (host) => host.label
            )
          },
    [desktopPlatform, hostLabelById, serverRepoList, servers, t]
  )
  const repos = useMemo(
    () => mergeTaskRepos(desktopRepos, serverRepoList),
    [desktopRepos, serverRepoList]
  )

  // A call can follow list arrival before React commits state; expose the latest list through a ref.
  const serverReposRef = useRef(serverRepoList)
  useLayoutEffect(() => {
    serverReposRef.current = serverRepoList
  }, [serverRepoList])
  const { ensureLoaded, reload } = desktopRepoList
  const client = useMemo(() => desktopClient && routeTaskRepoCalls(desktopClient), [desktopClient])

  const repoListEnsureLoaded = useCallback(
    async (): Promise<RepoSummary[]> =>
      mergeTaskRepos(await ensureLoaded(), serverReposRef.current),
    [ensureLoaded]
  )
  const repoListReload = useCallback(async (): Promise<RepoSummary[]> => {
    setServerListGeneration((generation) => generation + 1)
    return mergeTaskRepos(await reload(), serverReposRef.current)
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
