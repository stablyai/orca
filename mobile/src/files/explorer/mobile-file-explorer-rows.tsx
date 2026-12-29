import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type Dispatch,
  type SetStateAction
} from 'react'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useMobileFileContentSearch } from './use-mobile-file-content-search'
import {
  normalizeFileSearchQuery,
  type useMobileNativeChatFileSearch
} from '../../session/native-chat/composer/attachments/use-mobile-native-chat-file-search'
import {
  flattenDirectoryCache,
  getDirectoryCacheState,
  nextCompactFolderPaths,
  type DirectoryCache,
  type FileExplorerRow,
  type ToggleDirectory
} from './file-tree'
import {
  contentSearchRows,
  continuesFileSearch,
  listedPathMatches,
  searchResultRows
} from './file-search-rows'
import { useFileExplorerCompactFolders } from './file-explorer-compact-folders-preference'
import { useUploadRows } from './mobile-file-explorer-upload-queue'
import { withUploadRows } from './mobile-file-explorer-upload-rows'

type WorkspaceFileSearch = Pick<
  ReturnType<typeof useMobileNativeChatFileSearch>,
  'nativeChatFilePaths' | 'nativeChatFilesQuery' | 'loadNativeChatFiles'
>

// Opened folders add at most this many matches the host's search did not return.
const LISTED_MATCH_LIMIT = 32

/** The explorer's visible rows, folded by open folders or the workspace search's results, and what a folder tap does. */
export function useMobileFileExplorerRows({
  scope,
  legacyListTruncated,
  directoryCache,
  expanded,
  setExpanded,
  loadDirectory,
  search,
  contentSearch,
  connected
}: {
  scope: string
  legacyListTruncated: boolean
  directoryCache: DirectoryCache
  expanded: ReadonlySet<string>
  setExpanded: Dispatch<SetStateAction<Set<string>>>
  loadDirectory: (relativePath: string) => Promise<unknown>
  search: WorkspaceFileSearch
  /** Where hits inside files are searched for the same text; null where the host can't search contents. */
  contentSearch: { client: RpcClient | null; worktreeId: string } | null
  /** A search that failed while offline asks again once connected. */
  connected: boolean
}) {
  const t = useMobileTranslation()
  const compactFolders = useFileExplorerCompactFolders() && !legacyListTruncated
  // Held with the scope it was typed in, so a new worktree starts unfiltered without an effect.
  // This workspace's uploads show inside the folders they go to.
  const uploads = useUploadRows(scope)
  const [scopedFilter, setScopedFilter] = useState({ scope, text: '' })
  const filter = scopedFilter.scope === scope ? scopedFilter.text : ''
  const setFilter = useCallback((text: string) => setScopedFilter({ scope, text }), [scope])
  const filtering = filter.trim() !== ''
  const { nativeChatFilePaths, nativeChatFilesQuery, loadNativeChatFiles } = search
  useEffect(() => {
    if (filtering) {
      loadNativeChatFiles(filter)
    }
  }, [connected, filter, filtering, loadNativeChatFiles])
  // The last answer stays up while the next query is out, so results don't blank on every keystroke.
  const [held, setHeld] = useState<{ scope: string; query: string; paths: string[] } | null>(null)
  if (
    nativeChatFilesQuery !== null &&
    (held?.scope !== scope ||
      held.query !== nativeChatFilesQuery ||
      held.paths !== nativeChatFilePaths)
  ) {
    setHeld({ scope, query: nativeChatFilesQuery, paths: nativeChatFilePaths })
  }
  const typed = normalizeFileSearchQuery(filter)
  // While the next answer is out, the last one stays only if the new text narrows it.
  const answer =
    held?.scope === scope && filtering && continuesFileSearch(typed, held.query) ? held : null
  const searchPending = filtering && answer?.query !== typed
  const searchPaths = useMemo(() => {
    if (!filtering) {
      return []
    }
    const found = answer?.paths ?? []
    return [
      ...found,
      ...listedPathMatches(directoryCache, filter, LISTED_MATCH_LIMIT, new Set(found))
    ]
  }, [answer, directoryCache, filter, filtering])

  const content = useMobileFileContentSearch({
    client: contentSearch?.client ?? null,
    worktreeId: contentSearch?.worktreeId ?? '',
    query: filtering ? filter : '',
    enabled: contentSearch !== null,
    connected
  })
  const contentFiles = content.result?.files
  const hits = useMemo(() => (contentFiles ? contentSearchRows(contentFiles) : []), [contentFiles])
  // Carry a previous warning through a new search only while its content rows are visible.
  const showIncompleteNotice = content.incomplete && (!content.pending || hits.length > 0)
  const listedRows = useMemo(
    () =>
      filtering
        ? searchResultRows(searchPaths, directoryCache)
        : flattenDirectoryCache(directoryCache, expanded, compactFolders),
    [compactFolders, directoryCache, expanded, filtering, searchPaths]
  )
  const rows = useMemo<FileExplorerRow[]>(() => {
    // Uploads alone must not hide the searching or no-matches state.
    if (filtering && listedRows.length === 0 && hits.length === 0) {
      return listedRows
    }
    const listed = withUploadRows(listedRows, uploads, filtering ? 'search' : expanded)
    return filtering && hits.length > 0
      ? [...listed, { id: 'section:content', relativePath: '', depth: 0, kind: 'section' }, ...hits]
      : listed
  }, [expanded, filtering, hits, listedRows, uploads])

  // Subscribe to all newly discovered levels of open chains in the same render.
  if (compactFolders && !filtering) {
    const opening = nextCompactFolderPaths(rows, expanded)
    if (opening.length > 0) {
      setExpanded(new Set([...expanded, ...opening]))
    }
  }

  const toggleDirectory = useCallback<ToggleDirectory>(
    (relativePath, folderChain) => {
      const chain = folderChain ?? [relativePath]
      const opening = !expanded.has(chain[0])
      setExpanded((prev) => {
        const next = new Set(prev)
        for (const path of chain) {
          if (opening) {
            next.add(path)
          } else {
            next.delete(path)
          }
        }
        return next
      })
      const state = getDirectoryCacheState(directoryCache, relativePath)
      if (opening && !state?.loading && (!state?.entries || state.error)) {
        void loadDirectory(relativePath)
      }
    },
    [directoryCache, expanded, loadDirectory, setExpanded]
  )

  // A folder tapped in the search results opens in the tree, with its parents expanded.
  const revealDirectory = useCallback(
    (relativePath: string) => {
      setFilter('')
      const segments = relativePath.split('/')
      setExpanded((prev) => {
        const next = new Set(prev)
        for (let index = 1; index < segments.length; index += 1) {
          next.add(segments.slice(0, index).join('/'))
        }
        return next
      })
      if (!expanded.has(relativePath)) {
        toggleDirectory(relativePath)
      }
    },
    [expanded, setExpanded, setFilter, toggleDirectory]
  )

  return {
    filter,
    setFilter,
    filtering,
    rows,
    searchPending,
    contentPending: content.pending,
    incompleteNotice: showIncompleteNotice
      ? t(
          'files.fileExplorerPanel.contentSearchIncomplete',
          'Some matches inside files may be missing.'
        )
      : undefined,
    onToggleDirectory: filtering ? revealDirectory : toggleDirectory
  }
}
