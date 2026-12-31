import { useCallback, useRef, useSyncExternalStore } from 'react'
import {
  partialMatchKey,
  type QueryClient,
  type QueryKey,
  type UseQueryResult
} from '@tanstack/react-query'
import { hostScreenState } from '../../query/host-query-screen-state'
import type { ConnectionState } from '../../transport/connection/connection-state'
import { loadErrorLine } from '../../components/feedback/load-error-description'
import type { Translate } from '../../i18n/mobile-i18n'
import type { DirectoryState } from './file-tree'
import type { DirectoryRead } from './mobile-file-explorer-operations'

type FolderRead = Pick<UseQueryResult<DirectoryRead>, 'data' | 'error' | 'isFetching'>

// Stable, so useQueries memoizes the folder reads; a loaded folder's background refetch changes nothing here.
export function pickFolderReads(results: UseQueryResult<DirectoryRead>[]): FolderRead[] {
  return results.map(({ data, error, isFetching }) =>
    data === undefined ? { data, error, isFetching } : { data, error: null, isFetching: false }
  )
}

// Open folders whose parents are all open: only these are on screen, so only these refetch on reconnect.
export function shownFolders(expanded: ReadonlySet<string>): { relativePath: string }[] {
  return [...expanded]
    .filter((path) => {
      const segments = path.split('/')
      return segments.every(
        (_, index) => index === 0 || expanded.has(segments.slice(0, index).join('/'))
      )
    })
    .map((relativePath) => ({ relativePath }))
}

/** When the oldest of the shown listings was read. */
export function oldestRead(queryClient: QueryClient, listings: readonly QueryKey[]): number | null {
  const reads = listings
    .map((key) => queryClient.getQueryState(key)?.dataUpdatedAt ?? 0)
    .filter((readAt) => readAt > 0)
  return reads.length > 0 ? Math.min(...reads) : null
}

export function folderPathOf(key: QueryKey): string | undefined {
  const params: unknown = key[4]
  return typeof params === 'object' &&
    params !== null &&
    'relativePath' in params &&
    typeof params.relativePath === 'string'
    ? params.relativePath
    : undefined
}

export function directoryState(read: DirectoryRead): DirectoryState {
  return { entries: read.entries, total: read.total, hasMore: read.hasMore }
}

// Counts listings landing under `prefix` (keep it stable), observed or not: a folder closed before its read (or a
// later page) finished still feeds the filter.
export function useListingsVersion(queryClient: QueryClient, prefix: QueryKey): number {
  const version = useRef(0)
  const subscribe = useCallback(
    (notify: () => void) =>
      queryClient.getQueryCache().subscribe((event) => {
        if (
          event.type === 'updated' &&
          event.action.type === 'success' &&
          partialMatchKey(event.query.queryKey, prefix)
        ) {
          version.current += 1
          notify()
        }
      }),
    [prefix, queryClient]
  )
  return useSyncExternalStore(subscribe, () => version.current)
}

// A folder keeps its last rows while it refreshes or fails; only an empty one shows loading or why it is empty.
export function folderState(
  read: FolderRead,
  connState: ConnectionState,
  t: Translate
): DirectoryState {
  switch (hostScreenState(read, connState)) {
    case 'data':
      return read.data ? directoryState(read.data) : { entries: [] }
    case 'empty-loading':
      return { entries: [], loading: true }
    case 'empty-error':
      return {
        entries: [],
        error: loadErrorLine(read.error, t)
      }
    case 'empty-connecting':
    case 'empty-offline':
      return {
        entries: [],
        error:
          connState === 'connected'
            ? t('common.connectingToHost', 'Connecting to your computer…')
            : t('common.waitingForHost', 'Waiting for your computer…')
      }
  }
}
