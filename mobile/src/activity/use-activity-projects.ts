import { useQueries, type QueryObserverResult } from '@tanstack/react-query'
import { useCallback, useMemo } from 'react'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { isRenderableGitHubAvatarIcon } from '#shared/repository/appearance/repo-icon'
import {
  repoMarkKey,
  resolveRepoMarkAppearances
} from '#shared/repository/appearance/repo-mark-appearance'
import { DEFAULT_REPO_BADGE_COLOR } from '#shared/repository/appearance/repo-badge-color'
import { suggestRepoMonogram } from '#shared/repository/appearance/repo-monogram'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import type { AgentListRow } from '../agents/agent-list-rows'
import {
  hostRepoCatalogQuery,
  NO_HOST_LIST_INPUT,
  relayedHostRepoCatalogQuery,
  type HostRepoCatalog
} from '../host-screen/catalog/host-list-queries'
import type {
  HostRepoCatalogRow,
  MobileRenderableRepoIcon
} from '../host-screen/host-screen-reply-schema'
import { hostObserverOptions } from '../query/host-query'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { scopeRpcClientToExecutionHost } from '../worktree/execution-hosts/execution-host-scoped-rpc-client'
import type { ActivityEntry } from './activity-entries'

export type ActivityProject = Readonly<{
  name: string
  color: string
  icon: MobileRenderableRepoIcon
}>

const execOf = (row: AgentListRow): ExecutionHostId =>
  row.entry.executionHost?.id ?? LOCAL_EXECUTION_HOST_ID
const placeKey = (hostId: string, exec: string): string => `${hostId}\n${exec}`

/** A host's projects by repo id, marked as its desktop marks them. */
function catalogProjects(
  catalog: readonly HostRepoCatalogRow[]
): ReadonlyMap<string, ActivityProject> {
  const marks = resolveRepoMarkAppearances(
    catalog.map((repo) => ({
      id: repo.id,
      displayName: repo.displayName,
      badgeColor: repo.badgeColor ?? DEFAULT_REPO_BADGE_COLOR,
      addedAt: typeof repo.addedAt === 'number' ? repo.addedAt : 0,
      connectionId: repo.connectionId,
      executionHostId: getRepoExecutionHostId(repo),
      repoIcon:
        repo.repoIcon?.type === 'image'
          ? isRenderableGitHubAvatarIcon(repo.repoIcon)
            ? {
                type: 'image',
                src: repo.repoIcon.src,
                source: 'upload',
                label: repo.repoIcon.label
              }
            : undefined
          : repo.repoIcon
    }))
  )
  const projects = new Map<string, ActivityProject>()
  for (const repo of catalog) {
    const place = { id: repo.id, executionHostId: getRepoExecutionHostId(repo) }
    const mark = marks.get(repoMarkKey({ ...place, connectionId: repo.connectionId }))
    if (mark) {
      // Agent rows name no SSH connection, so they look projects up without it.
      const project = { name: repo.displayName, color: mark.color, icon: mark.icon }
      projects.set(repoMarkKey(place), project)
      // An SSH project's rows don't say which host it is on; its id finds it when no other shares it.
      if (catalog.every((other) => other === repo || other.id !== repo.id)) {
        projects.set(repo.id, project)
      }
    }
  }
  return projects
}

/** Each agent row's project. Reads only the hosts whose rows are listed, and only while `subscribed`. */
export function useActivityProjects(
  entries: readonly ActivityEntry[],
  clients: readonly { hostId: string; client: RpcClient }[],
  subscribed: boolean
): (row: AgentListRow) => ActivityProject {
  // A string, so the reads keep their identity while the list's rows change.
  const placeKeys = [
    ...new Set(
      entries.flatMap((entry) =>
        entry.kind === 'agent' && !entry.row.entry.bot
          ? [placeKey(entry.row.hostId, execOf(entry.row))]
          : []
      )
    )
  ]
    .sort()
    .join('\0')
  const places = useMemo(() => (placeKeys ? placeKeys.split('\0') : []), [placeKeys])
  const queries = useMemo(() => {
    const byHost = new Map(clients.map((entry) => [entry.hostId, entry.client]))
    return places.map((place) => {
      const [hostId = '', execId] = place.split('\n')
      const exec = normalizeExecutionHostId(execId) ?? LOCAL_EXECUTION_HOST_ID
      const client = byHost.get(hostId) ?? null
      const options = hostObserverOptions(
        exec === LOCAL_EXECUTION_HOST_ID ? hostRepoCatalogQuery : relayedHostRepoCatalogQuery,
        client && exec !== LOCAL_EXECUTION_HOST_ID
          ? scopeRpcClientToExecutionHost(client, exec)
          : client,
        hostId,
        { exec },
        NO_HOST_LIST_INPUT
      )
      return exec === LOCAL_EXECUTION_HOST_ID ? options : { ...options, refetchInterval: 60_000 }
    })
  }, [places, clients])
  const combine = useCallback(
    (results: QueryObserverResult<HostRepoCatalog>[]) => results.map((result) => result.data),
    []
  )
  const catalogs = useQueries({ queries, combine, subscribed })
  const projectsByPlace = useMemo(
    () =>
      new Map(
        places.map((place, at) => [place, catalogProjects(catalogs[at]?.catalog ?? [])] as const)
      ),
    [places, catalogs]
  )
  return useCallback(
    (row) => {
      const exec = execOf(row)
      const projects = projectsByPlace.get(placeKey(row.hostId, exec))
      const id = getRepoIdFromWorktreeId(row.entry.worktreeId)
      // A scoped relay can describe its own projects as local.
      const known =
        projects?.get(repoMarkKey({ id, executionHostId: exec })) ??
        projects?.get(repoMarkKey({ id, executionHostId: LOCAL_EXECUTION_HOST_ID })) ??
        projects?.get(id)
      // Until the list arrives, or for a folder it doesn't name, the row's own project name.
      const name = row.entry.repo || row.entry.workspaceName
      return (
        known ?? {
          name,
          color: DEFAULT_REPO_BADGE_COLOR,
          icon: { type: 'letters', text: suggestRepoMonogram(name) }
        }
      )
    },
    [projectsByPlace]
  )
}
