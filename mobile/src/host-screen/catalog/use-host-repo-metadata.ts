import { useEffect, useMemo } from 'react'
import { getRepoExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import { repoIconFeedKey } from '../../../../src/shared/sidebar-list/catalog/repo-icon-data-urls-contract'
import { useHostQuery } from '../../query/host-query'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { buildRepoHostIdByRepoId } from '../../worktree/row-presentation/worktree-host-context-labels'
import { buildSshHostHealthById } from '../../worktree/execution-hosts/worktree-host-health'
import { projectGroupIconIds } from '../../worktree/project-sections/project-group-icons'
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

// The host's repos and their host labels; repo metadata is decorative, so a failed read keeps what is shown.
export function useHostRepoMetadata(args: {
  client: RpcClient | null
  hostId: string | undefined
  state: HostScreenState
  subscribed: boolean
  refreshGeneration?: number
}): void {
  const { client, hostId, state, subscribed, refreshGeneration } = args
  const {
    setHostLabelById,
    setHostHealthById,
    setDesktopRepos,
    setHostPlatform,
    setProjectGroupImages,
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
            ...new Set([
              ...repos.data.catalog.flatMap(
                (repo) => repos.data.repoIconIds[repoIconFeedKey(repo)] ?? []
              ),
              ...projectGroupIconIds(Object.entries(repos.data.repoIconIds)).map(([, id]) => id)
            ])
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
  // Applied when the catalog changes (structural sharing keeps an unchanged one), and again on a host switch,
  // which clears the shown repos while the cache keeps them.
  useEffect(() => {
    if (repos.data) {
      const { catalog, repoIconIds } = repos.data
      setDesktopRepos(
        catalog.map((repo) => {
          const iconId = repoIconIds[repoIconFeedKey(repo)]
          return desktopSectionRepo(repo, iconId ? iconDataUrls.get(iconId) : undefined)
        })
      )
      setProjectGroupImages(
        new Map(
          projectGroupIconIds(Object.entries(repoIconIds)).flatMap(([key, id]) => {
            const dataUrl = iconDataUrls.get(id)
            return dataUrl ? [[key, dataUrl] as const] : []
          })
        )
      )
      setRepoHostIdByRepoId(buildRepoHostIdByRepoId(catalog))
    }
  }, [repos.data, iconDataUrls, hostId])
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
