import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useFocusEffect } from 'expo-router'
import { focusManager, useQueryClient, type UseQueryResult } from '@tanstack/react-query'
import type { GitFileStatus } from '#shared/git/status/git-status-types'
import {
  buildFolderStatusMap,
  buildIgnoredSet,
  buildStatusMap,
  getPathDecoration,
  shouldShowIgnoredDecoration
} from '#shared/git/status/git-path-decoration'
import { innerRepoNodeStatus, openInnerRepos } from '#shared/git/status/inner-repo-status'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { defineHostQuery, useHostQueries, useHostQuery } from '../../query/host-query'
import { refetchHostQueryAfterInFlight } from '../../query/host-event-router'
import { hostQueryKey, hostScopeKey, type HostQueryTarget } from '../../query/host-query-key'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  gitStatusSummaryQuery,
  serverGitStatusSummaryQuery
} from '../../source-control/changes/mobile-git-status-query'
import {
  getDirectoryCacheState,
  joinRelativePath,
  shouldIncludeMobileFileExplorerEntry,
  type DirectoryCache,
  type FileExplorerRow
} from './file-tree'
import { MAX_IGNORED_QUERY_PATHS, requestIgnoredPaths } from './mobile-ignored-paths-request'
import {
  innerRepoStatusesOf,
  pickInnerRepoReads,
  innerRepoStatusQuery,
  serverInnerRepoStatusQuery
} from './mobile-inner-repo-status-query'

type MobileFileDecoration = { status: GitFileStatus | null; ignored: boolean }
export type DecorateFileRow = (relativePath: string, isDirectory: boolean) => MobileFileDecoration

const NO_DECORATION: MobileFileDecoration = { status: null, ignored: false }

// No file name holds a slash, so a folder's listed names travel as one key-safe string.
const NAME_SEPARATOR = '/'

// One answer per listed slice of a folder, so opening a folder asks only about its own rows.
const ignoredPathsQuery = defineHostQuery({
  family: 'git.checkIgnored',
  staleTime: 30_000,
  refetchOnWindowFocus: true,
  fetch: (client: RpcClient, target, input: { folder: string; names: string }) =>
    requestIgnoredPaths(
      client,
      `id:${target.worktree ?? ''}`,
      input.names.split(NAME_SEPARATOR).map((name) => joinRelativePath(input.folder, name))
    )
})

function shownRowsByFolder(rows: readonly FileExplorerRow[]): Map<string, string[]> {
  const byFolder = new Map<string, string[]>()
  for (const row of rows) {
    if (row.kind === 'directory' || row.kind === 'text' || row.kind === 'binary') {
      const slash = row.relativePath.lastIndexOf('/')
      const folder = slash === -1 ? '' : row.relativePath.slice(0, slash)
      const name = slash === -1 ? row.relativePath : row.relativePath.slice(slash + 1)
      const list = byFolder.get(folder)
      if (list) {
        list.push(name)
      } else {
        byFolder.set(folder, [name])
      }
    }
  }
  return byFolder
}

// A plain list, so equal answers keep its identity.
const pickIgnoredPaths = (results: UseQueryResult<string[]>[]): string[] =>
  results.flatMap((result) => result.data ?? [])

/** Desktop's tree decorations: git status colours and letters, folders rolled up, ignored rows dimmed. */
export function useMobileFileExplorerDecorations(args: {
  host: { hostId: string; client: RpcClient | null }
  target: HostQueryTarget & { worktree: string }
  /** False until the root folder is listed. */
  enabled: boolean
  directoryCache: DirectoryCache
  rows: readonly FileExplorerRow[]
  /** The open folders the tree shows; none while a search covers it. */
  openFolders: readonly { relativePath: string }[]
}): DecorateFileRow {
  const { host, target, directoryCache, rows, openFolders } = args
  // Folder workspaces have no repository to read status or ignore rules from.
  const enabled = args.enabled && !target.worktree.startsWith('folder:')
  const isLocal = target.exec === LOCAL_EXECUTION_HOST_ID
  const { data: status } = useHostQuery(
    isLocal ? gitStatusSummaryQuery : serverGitStatusSummaryQuery,
    host,
    target,
    {},
    { enabled }
  )
  const entries = status?.kind === 'ready' ? status.status.entries : undefined
  const ignoreCase = status?.kind === 'ready' && status.status.ignoreCase === true
  const statusByPath = useMemo(
    () => buildStatusMap(entries ?? [], ignoreCase),
    [entries, ignoreCase]
  )
  const folderStatusByPath = useMemo(
    () => buildFolderStatusMap(entries ?? [], ignoreCase),
    [entries, ignoreCase]
  )

  const reportedRows = useMemo(
    () =>
      openInnerRepos(
        entries ?? [],
        ignoreCase,
        openFolders.map(({ relativePath }) => relativePath),
        { getRowByPath: (relativePath) => ({ relativePath }) }
      ),
    [entries, ignoreCase, openFolders]
  )
  const innerRepos = useMemo(
    () => [...reportedRows.keys()].map((path) => ({ path })),
    [reportedRows]
  )
  // Without a client the last letters stay and nothing is read, so they are there when Files is uncovered.
  const [covered, setCovered] = useState(true)
  const hasInnerRepo = innerRepos.length > 0
  useFocusEffect(
    useCallback(() => {
      if (!hasInnerRepo) {
        return
      }
      setCovered(false)
      return () => setCovered(true)
    }, [hasInnerRepo])
  )
  const innerRepoReads = useHostQueries(
    isLocal ? innerRepoStatusQuery : serverInnerRepoStatusQuery,
    covered ? { ...host, client: null } : host,
    target,
    innerRepos,
    pickInnerRepoReads
  )
  const innerRepoStatuses = useMemo(() => innerRepoStatusesOf(innerRepoReads), [innerRepoReads])

  // Read a repo again when its own row in the project changes; one that closes is read when it opens again.
  const queryClient = useQueryClient()
  const { exec, worktree } = target
  const { family } = isLocal ? innerRepoStatusQuery : serverInnerRepoStatusQuery
  const lastRows = useRef({ worktree, rows: reportedRows })
  useEffect(() => {
    const last = lastRows.current
    lastRows.current = { worktree, rows: reportedRows }
    for (const [path, row] of last.worktree === worktree ? last.rows : []) {
      const query = queryClient
        .getQueryCache()
        .find({ queryKey: hostQueryKey(host.hostId, family, { exec, worktree }, { path }) })
      // Null: an older computer refused, and asking again gets the same answer.
      if (query && query.state.data !== null && reportedRows.get(path) !== row) {
        query.invalidate()
        refetchHostQueryAfterInFlight(queryClient, query)
      }
    }
  }, [exec, family, host.hostId, queryClient, reportedRows, worktree])

  // Closing a folder ends its read; covering Files or leaving the app only hides it.
  useEffect(() => {
    const giveUpReads = (isHidden: boolean) =>
      void queryClient.cancelQueries({
        queryKey: [...hostScopeKey(host.hostId), family, { exec, worktree }],
        predicate: (query) => isHidden || !query.isActive()
      })
    if (covered) {
      giveUpReads(false)
      return
    }
    return focusManager.subscribe((isFocused) => {
      if (!isFocused) {
        giveUpReads(true)
      }
    })
  }, [covered, exec, family, host.hostId, queryClient, worktree])

  // Only a repository answers status, and only folders with rows on screen are asked about.
  const repository = enabled && status?.kind === 'ready' && !status.status.readError
  const shownByFolder = useMemo(
    () => (repository ? shownRowsByFolder(rows) : new Map<string, string[]>()),
    [repository, rows]
  )
  const ignoredInputs = useMemo(
    () =>
      [...shownByFolder.entries()].flatMap(([folder, visibleNames]) => {
        const cachedEntries = getDirectoryCacheState(directoryCache, folder)?.entries
        const names = cachedEntries
          ? cachedEntries.filter(shouldIncludeMobileFileExplorerEntry).map((entry) => entry.name)
          : visibleNames
        // Slices follow listing order, so "Show more" appends one and the earlier ones keep their cached answers.
        const slices = []
        for (let start = 0; start < names.length; start += MAX_IGNORED_QUERY_PATHS) {
          const slice = names.slice(start, start + MAX_IGNORED_QUERY_PATHS)
          slices.push({ folder, names: slice.join(NAME_SEPARATOR) })
        }
        return slices
      }),
    [directoryCache, shownByFolder]
  )
  const ignoredPaths = useHostQueries(
    ignoredPathsQuery,
    host,
    target,
    ignoredInputs,
    pickIgnoredPaths
  )
  const ignored = useMemo(() => buildIgnoredSet(ignoredPaths), [ignoredPaths])

  return useCallback(
    (relativePath, isDirectory) => {
      const rowStatus =
        innerRepoNodeStatus(innerRepoStatuses, { isDirectory, relativePath }) ??
        getPathDecoration(isDirectory ? folderStatusByPath : statusByPath, relativePath)
      const rowIgnored = shouldShowIgnoredDecoration(rowStatus, ignored, relativePath)
      return rowStatus === null && !rowIgnored
        ? NO_DECORATION
        : { status: rowStatus, ignored: rowIgnored }
    },
    [folderStatusByPath, ignored, innerRepoStatuses, statusByPath]
  )
}
