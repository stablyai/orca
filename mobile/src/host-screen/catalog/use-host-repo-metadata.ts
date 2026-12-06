import { useEffect, useMemo } from 'react'
import { hashKey, useQueryClient } from '@tanstack/react-query'
import { getRepoExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import { repoIconFeedKey } from '../../../../src/shared/sidebar-list/catalog/repo-icon-data-urls-contract'
import { useHostQuery } from '../../query/host-query'
import { holdsRestoredHostQueryData } from '../../query/host-query-persistence'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { legacyListingOmissions } from '../../worktree/catalog/hosted-worktree-catalog-listing'
import { buildRepoHostIdByRepoId } from '../../worktree/row-presentation/worktree-host-context-labels'
import { buildSshHostHealthById } from '../../worktree/execution-hosts/worktree-host-health'
import type { SectionRepo } from '../../worktree/workspace-list/workspace-list-types'
import {
  catalogNeedsHostLabels,
  HOST_LIST_TARGET,
  hostRepoCatalogKey,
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
    projectGroupId: repo.projectGroupId,
    hiddenAt: repo.hiddenAt,
    ...(repo.badgeColor ? { badgeColor: repo.badgeColor } : {}),
    ...(repoIcon ? { repoIcon } : {})
  }
}

// The host's repos and their host labels; repo metadata is decorative, so a failed read keeps what is shown.
export function useHostRepoMetadata(args: {
  client: RpcClient | null
  hostId: string | undefined
  state: HostScreenState
  subscribed: boolean
  refreshGeneration?: number
}): void {
  const { client, hostId, state, subscribed, refreshGeneration } = args
  const queryClient = useQueryClient()
  const {
    setHostLabelById,
    setHostHealthById,
    setDesktopRepoCatalog,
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
  const iconDataUrls = useHostRepoIconDataUrls(client, iconIds, refreshGeneration)
  const repoCatalog = repos.data
  const desktopRepos = useMemo(
    () =>
      repoCatalog?.catalog.map((repo) => {
        const iconId = repoCatalog.repoIconIds[repoIconFeedKey(repo)]
        return desktopSectionRepo(repo, iconId ? iconDataUrls.get(iconId) : undefined)
      }),
    [repoCatalog, iconDataUrls]
  )
  const listing = state.worktreeDisplay.listing
  const needsLabels =
    (repos.data !== undefined && catalogNeedsHostLabels(repos.data.catalog)) ||
    listing?.coverage?.unknown.some(([key]) => key.startsWith('host:ssh:')) ||
    (listing?.mode === 'legacy' &&
      legacyListingOmissions(listing).some((id) => id.startsWith('ssh:')))
  const labels = useHostQuery(hostRepoLabelsQuery, host, HOST_LIST_TARGET, NO_HOST_LIST_INPUT, {
    ...options,
    enabled: options.enabled && needsLabels
  })
  useEffect(() => {
    if (hostId && desktopRepos) {
      const authority =
        repos.isSuccess &&
        !repos.isStale &&
        !repos.isFetching &&
        !holdsRestoredHostQueryData(queryClient, hashKey(hostRepoCatalogKey(hostId)))
          ? repoCatalog?.authority
          : undefined
      setDesktopRepoCatalog((held) =>
        held.rows === desktopRepos && held.authority === authority
          ? held
          : { rows: desktopRepos, authority }
      )
    }
  }, [
    desktopRepos,
    repoCatalog?.authority,
    repos.dataUpdatedAt,
    repos.isSuccess,
    repos.isStale,
    repos.isFetching,
    hostId
  ])
  useEffect(() => {
    if (repoCatalog) {
      setRepoHostIdByRepoId(buildRepoHostIdByRepoId(repoCatalog.catalog))
    }
  }, [repoCatalog, hostId])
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
}
