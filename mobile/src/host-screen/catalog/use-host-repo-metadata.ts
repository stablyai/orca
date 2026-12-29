import { useEffect, useMemo, useState } from 'react'
import { getRepoExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import { repoIconFeedKey } from '../../../../src/shared/sidebar-list/catalog/repo-icon-data-urls-contract'
import { recomputeOn } from '../../hooks/recompute-on'
import { useHostQuery } from '../../query/host-query'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { buildRepoHostIdByRepoId } from '../../worktree/row-presentation/worktree-host-context-labels'
import { buildSshHostHealthById } from '../../worktree/execution-hosts/worktree-host-health'
import type { SectionRepo } from '../../worktree/workspace-list/workspace-list-types'
import {
  catalogNeedsHostLabels,
  HOST_LIST_TARGET,
  hostRepoCatalogQuery,
  hostRepoLabelsQuery,
  NO_HOST_LIST_INPUT,
  useHostCatalogQuery
} from './host-list-queries'
import type { HostRepoCatalogRow } from '../host-screen-reply-schema'
import type { HostScreenState } from '../use-host-screen-state'
import { useHostRepoIconDataUrls } from './use-host-repo-icon-data-urls'

const NO_ICON_IDS: readonly string[] = []

function desktopSectionRepo(
  repo: HostRepoCatalogRow,
  iconDataUrl: string | null | undefined
): SectionRepo {
  // The host's small PNG of an image icon; the page shell would refuse an https one.
  const repoIcon =
    iconDataUrl && repo.repoIcon?.type === 'image'
      ? { ...repo.repoIcon, src: iconDataUrl }
      : repo.repoIcon
  return {
    id: repo.id,
    displayName: repo.displayName,
    path: repo.path ?? repo.id,
    executionHostId: getRepoExecutionHostId(repo),
    ...(repo.badgeColor ? { badgeColor: repo.badgeColor } : {}),
    ...(repoIcon ? { repoIcon } : {})
  }
}

export type SearchRepoCatalog = {
  repos: readonly HostRepoCatalogRow[]
  /** A live answer can carry hidden markers before its icon projection is installed. */
  confirmed: boolean
  ready: boolean
}

// The host's repos and their host labels; repo metadata is decorative, so a failed read keeps what is shown.
export function useHostRepoMetadata(args: {
  client: RpcClient | null
  hostId: string | undefined
  state: HostScreenState
  subscribed: boolean
  refreshGeneration?: number
}): SearchRepoCatalog {
  const { client, hostId, state, subscribed, refreshGeneration } = args
  const {
    setHostLabelById,
    setHostHealthById,
    setDesktopRepos,
    setHostPlatform,
    setRepoHostIdByRepoId
  } = state
  const host = { hostId: hostId ?? '', client }
  const options = { enabled: !!hostId, subscribed, refetchInterval: 60_000 }
  const {
    data: repoList,
    dataUpdatedAt,
    confirmed
  } = useHostCatalogQuery(hostRepoCatalogQuery, host, options)
  // Rebuilt on every settled read, so an icon read that failed is asked again on the next poll.
  const iconIds = useMemo(
    () =>
      recomputeOn([dataUpdatedAt], () =>
        repoList
          ? [
              ...new Set(
                repoList.catalog.flatMap(
                  (repo) => repoList.repoIconIds[repoIconFeedKey(repo)] ?? []
                )
              )
            ]
          : NO_ICON_IDS
      ),
    [repoList, dataUpdatedAt]
  )
  const iconDataUrls = useHostRepoIconDataUrls(client, iconIds, refreshGeneration, subscribed)
  const needsLabels = repoList !== undefined && catalogNeedsHostLabels(repoList.catalog)
  const labels = useHostQuery(hostRepoLabelsQuery, host, HOST_LIST_TARGET, NO_HOST_LIST_INPUT, {
    ...options,
    enabled: options.enabled && needsLabels
  })
  const desktopRepos = useMemo(() => {
    if (!repoList) {
      return null
    }
    const { catalog, repoIconIds } = repoList
    return catalog.map((repo) => {
      const iconId = repoIconIds[repoIconFeedKey(repo)]
      return desktopSectionRepo(repo, iconId ? iconDataUrls.get(iconId) : undefined)
    })
  }, [repoList, iconDataUrls])
  // A later icon can replace the projection without invalidating the installed catalog.
  const [installed, setInstalled] = useState<{
    hostId: string | undefined
    catalog: readonly HostRepoCatalogRow[]
    repos: readonly SectionRepo[]
  }>()
  // A host switch clears the shown repos while the cache keeps them.
  useEffect(() => {
    if (desktopRepos && repoList) {
      setDesktopRepos(desktopRepos)
      setInstalled({ hostId, catalog: repoList.catalog, repos: desktopRepos })
      setRepoHostIdByRepoId(buildRepoHostIdByRepoId(repoList.catalog))
    }
  }, [repoList, desktopRepos, hostId])
  useEffect(() => {
    if (needsLabels && labels.data) {
      setHostHealthById(buildSshHostHealthById(labels.data.sshTargetSummaries))
      setHostLabelById(new Map(labels.data.hostLabels))
      setHostPlatform(labels.data.platform)
    } else if (repoList && !needsLabels) {
      // Clear labels for departed hosts so stale metadata cannot badge remaining rows.
      setHostHealthById(new Map())
      setHostLabelById(new Map())
    }
  }, [needsLabels, labels.data, repoList, hostId])
  // Search needs repo.list's hidden markers even before the list installs its icon projection.
  const ready =
    confirmed &&
    !!hostId &&
    installed?.hostId === hostId &&
    installed.catalog === repoList?.catalog &&
    installed.repos === state.desktopRepos
  return useMemo(
    () => ({ repos: repoList?.catalog ?? [], confirmed, ready }),
    [repoList, confirmed, ready]
  )
}
