import { useCallback, useMemo } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { recomputeOn } from '../../hooks/recompute-on'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { prefetchHostQuery, useHostQueries, useHostQuery } from '../../query/host-query'
import { hostQueryKey, hostScopeKey, type HostQueryTarget } from '../../query/host-query-key'
import type { ConnectionState } from '../../transport/connection/connection-state'
import { useForceReconnect } from '../../transport/connection/host-client-hooks'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { ROOT_DIRECTORY } from './file-directory-storage'
import type { DirectoryCache, DirectoryState } from './file-tree'
import {
  directoryState,
  folderPathOf,
  folderState,
  oldestRead,
  pickFolderReads,
  shownFolders,
  useListingsVersion
} from './mobile-file-explorer-directory-cache'
import { fileDirectoryQuery, type DirectoryRead } from './mobile-file-explorer-operations'
import { useMobileFileExplorerPaging } from './use-mobile-file-explorer-paging'
import {
  useMobileFileExplorerSymlinks,
  withOpenedSymlinkDirectories
} from './use-mobile-file-explorer-symlinks'
import type { useOpenFolders } from './use-open-folders'

/** What each folder of the workspace holds: read for those on screen, kept for the others. */
export function useFolderListings({
  scope,
  hostId,
  client,
  connState,
  target,
  openFolders
}: {
  scope: string
  hostId: string
  client: RpcClient | null
  connState: ConnectionState
  /** Keep it stable: the listings are cached under it. */
  target: HostQueryTarget & { worktree: string }
  openFolders: ReturnType<typeof useOpenFolders>
}) {
  const t = useMobileTranslation()
  const queryClient = useQueryClient()
  const forceReconnect = useForceReconnect()
  const { place, expanded, setExpanded } = openFolders
  const host = { hostId, client }
  const rootQuery = useHostQuery(fileDirectoryQuery, host, target, ROOT_DIRECTORY)
  const rootRead = rootQuery.data
  const rootListed = rootRead !== undefined
  const folders = useMemo(() => (rootListed ? shownFolders(expanded) : []), [expanded, rootListed])
  const folderReads = useHostQueries(fileDirectoryQuery, host, target, folders, pickFolderReads)

  const listedAt = useMemo(
    () =>
      connState === 'connected'
        ? null
        : oldestRead(
            queryClient,
            [ROOT_DIRECTORY, ...folders].map((folder) =>
              hostQueryKey(hostId, fileDirectoryQuery.family, target, folder)
            )
          ),
    [connState, folders, hostId, queryClient, target]
  )

  const refreshDirectory = useCallback(
    (relativePath: string) =>
      queryClient.refetchQueries({
        queryKey: hostQueryKey(hostId, fileDirectoryQuery.family, target, { relativePath }),
        exact: true
      }),
    [hostId, queryClient, target]
  )

  const symlinks = useMobileFileExplorerSymlinks({
    scope,
    openedLinks: place.openedLinks,
    client,
    connState,
    worktreeId: target.worktree,
    setExpanded,
    refreshDirectory
  })
  const { openedSymlinkDirs } = symlinks

  const { folderPaging, showMore } = useMobileFileExplorerPaging({
    scope,
    hostId,
    client,
    target
  })
  const listingsKey = useMemo(
    () => [...hostScopeKey(hostId), fileDirectoryQuery.family, target],
    [hostId, target]
  )
  const listingsVersion = useListingsVersion(queryClient, listingsKey)

  const directoryCache = useMemo(
    () =>
      recomputeOn([listingsVersion, rootRead], (): DirectoryCache => {
        // Closed folders and earlier visits stay in the cache, so reopening one shows its rows at once.
        const cached = queryClient.getQueriesData<DirectoryRead>({ queryKey: listingsKey })
        const withOpenedLinks = (relativePath: string, state: DirectoryState): DirectoryState => {
          const entries = withOpenedSymlinkDirectories(
            state.entries,
            relativePath,
            openedSymlinkDirs
          )
          return entries === state.entries ? state : { ...state, entries }
        }
        // fromEntries keeps a folder named __proto__ an own key; assignment would set the prototype.
        return Object.fromEntries([
          ...cached.flatMap(([key, data]): [string, DirectoryState][] => {
            const relativePath = folderPathOf(key)
            return relativePath !== undefined && data
              ? [[relativePath, withOpenedLinks(relativePath, directoryState(data))]]
              : []
          }),
          ...folders.map(({ relativePath }, index): [string, DirectoryState] => [
            relativePath,
            withOpenedLinks(relativePath, folderState(folderReads[index], connState, t))
          ])
        ])
      }),
    // listingsVersion and rootRead mark cache writes that getQueriesData reads but nothing here observes.
    [
      connState,
      folderReads,
      folders,
      listingsKey,
      listingsVersion,
      openedSymlinkDirs,
      queryClient,
      rootRead,
      t
    ]
  )

  const retryDirectory = useCallback(
    (relativePath: string) => {
      if (connState !== 'connected' && hostId) {
        // The connected edge refetches every folder on screen.
        void forceReconnect(hostId)
        return
      }
      void refreshDirectory(relativePath)
    },
    [connState, forceReconnect, hostId, refreshDirectory]
  )

  const readAhead = useCallback(
    (relativePath: string) => {
      if (client && connState === 'connected') {
        void prefetchHostQuery(queryClient, fileDirectoryQuery, { hostId, client }, target, {
          relativePath
        })
      }
    },
    [client, connState, hostId, queryClient, target]
  )

  return {
    rootQuery,
    rootListed,
    folders,
    listedAt,
    directoryCache,
    refreshDirectory,
    retryDirectory,
    readAhead,
    symlinks,
    folderPaging,
    showMore
  }
}
