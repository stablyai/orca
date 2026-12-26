import { useEffect, useMemo } from 'react'
import { getRepoExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import { repoIconFeedKey } from '../../../../src/shared/sidebar-list/catalog/repo-icon-data-urls-contract'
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
  NO_HOST_LIST_INPUT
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
  const repos = useHostQuery(
    hostRepoCatalogQuery,
    host,
    HOST_LIST_TARGET,
    NO_HOST_LIST_INPUT,
    options
  )
  // Rebuilt on every settled read, so an icon read that failed is asked again on the next poll.
  const iconIds = useMemo(
    () =>
      repos.data
        ? [
            ...new Set(
              repos.data.catalog.flatMap(
                (repo) => repos.data.repoIconIds[repoIconFeedKey(repo)] ?? []
              )
            )
          ]
        : NO_ICON_IDS,
    [repos.data, repos.dataUpdatedAt]
  )
  const iconDataUrls = useHostRepoIconDataUrls(client, iconIds, refreshGeneration, subscribed)
  const needsLabels = repos.data !== undefined && catalogNeedsHostLabels(repos.data.catalog)
  const labels = useHostQuery(hostRepoLabelsQuery, host, HOST_LIST_TARGET, NO_HOST_LIST_INPUT, {
    ...options,
    enabled: options.enabled && needsLabels
  })
  const desktopRepos = useMemo(() => {
    if (!repos.data) {
      return null
    }
    const { catalog, repoIconIds } = repos.data
    return catalog.map((repo) => {
      const iconId = repoIconIds[repoIconFeedKey(repo)]
      return desktopSectionRepo(repo, iconId ? iconDataUrls.get(iconId) : undefined)
    })
  }, [repos.data, iconDataUrls])
  // A host switch clears the shown repos while the cache keeps them.
  useEffect(() => {
    if (desktopRepos && repos.data) {
      setDesktopRepos(desktopRepos)
      setRepoHostIdByRepoId(buildRepoHostIdByRepoId(repos.data.catalog))
    }
  }, [repos.data, desktopRepos, hostId])
  useEffect(() => {
    if (needsLabels && labels.data) {
      setHostHealthById(buildSshHostHealthById(labels.data.sshTargetSummaries))
      setHostLabelById(new Map(labels.data.hostLabels))
      setHostPlatform(labels.data.platform)
    } else if (repos.data && !needsLabels) {
      // Clear labels for departed hosts so stale metadata cannot badge remaining rows.
      setHostHealthById(new Map())
      setHostLabelById(new Map())
    }
  }, [needsLabels, labels.data, repos.data, hostId])
  // Search needs repo.list's hidden markers even before the list installs its icon projection.
  const ready =
    repos.isSuccess && repos.fetchStatus === 'idle' && state.desktopRepos === desktopRepos
  return useMemo(() => ({ repos: repos.data?.catalog ?? [], ready }), [repos.data, ready])
}
