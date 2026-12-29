import { useCallback, useMemo, useState } from 'react'
import { getRelativePathInsideRoot } from '@/lib/path'
import {
  useRuntimeFileListForWorktree,
  type RuntimeFileListState
} from '@/components/file-actions/quick-open/quick-open-file-list'
import {
  findNameMatches,
  isNameFilterQueryTooLarge,
  NAME_MATCH_PREVIEW_LIMIT,
  prepareFolderMatchCandidates,
  prepareNameMatchCandidates,
  type NameMatchCandidates,
  type NameMatchResults
} from '../combined-search/name-match-results'

const NO_NAME_MATCHES: NameMatchResults = { total: 0, matches: [] }
const NO_CANDIDATES: NameMatchCandidates = []
const NO_FOLDERS: readonly string[] = []

type UseFileExplorerNameFilterResult = {
  hasNameFilterQuery: boolean
  nameFilterFiles: RuntimeFileListState
  /** null while the listing for this query is loading. */
  nameMatches: NameMatchResults | null
  /** Too large to list here or on the host, so an empty result describes no search. */
  nameQuerySkipped: boolean
  /** Folders named by the query, derived from the same listing; null while it loads. */
  folderMatches: NameMatchResults | null
  /** Show all is on for this query, so `nameMatches` lists every match. */
  showingAllNames: boolean
  showAllNameMatches: () => void
  showingAllFolders: boolean
  showAllFolderMatches: () => void
}

/** Name half of the combined search: the same listing request as the old name filter, projected to flat ranked rows. */
export function useFileExplorerNameFilter({
  query,
  activeWorktreeId,
  worktreePath,
  displayRootPath,
  showDotfiles,
  listedFolders = NO_FOLDERS,
  remotePreviewLimit = NAME_MATCH_PREVIEW_LIMIT,
  refreshNonce = 0
}: {
  query: string
  activeWorktreeId: string | null
  worktreePath: string | null
  displayRootPath: string | null
  showDotfiles: boolean
  /** Relative directory paths, including empty folders the file listing cannot see. */
  listedFolders?: readonly string[]
  /** Legacy remote listings can include ignored paths that consume preview slots. */
  remotePreviewLimit?: number
  refreshNonce?: number
}): UseFileExplorerNameFilterResult {
  const hasNameFilterQuery = query.trim().length > 0
  const queryTooLarge = useMemo(() => isNameFilterQueryTooLarge(query), [query])
  const nameFilterFiles = useRuntimeFileListForWorktree({
    enabled: hasNameFilterQuery && !queryTooLarge,
    worktreeId: activeWorktreeId,
    query,
    hideDotfiles: !showDotfiles,
    // Why: a remote host returns only its top matches, so it has to know the folder.
    scopePath:
      (worktreePath && displayRootPath
        ? getRelativePathInsideRoot(displayRootPath, worktreePath)
        : null) || undefined,
    whenCapped: 'filter-on-host',
    reloadWhenStale: true,
    refreshNonce
  })
  const [showAllQuery, setShowAllQuery] = useState<string | null>(null)
  const showAll = showAllQuery === query
  const [showAllFoldersQuery, setShowAllFoldersQuery] = useState<string | null>(null)
  const showAllFolders = showAllFoldersQuery === query
  const { files, loading, operationOwner } = nameFilterFiles
  const previewLimit =
    operationOwner?.kind === 'runtime' || operationOwner?.kind === 'ssh'
      ? remotePreviewLimit
      : NAME_MATCH_PREVIEW_LIMIT
  // Why: local listings keep their identity across queries, so keystrokes reuse the normalized paths.
  const candidates = useMemo(
    () => (worktreePath ? prepareNameMatchCandidates(files, worktreePath) : NO_CANDIDATES),
    [files, worktreePath]
  )
  // Why: built only while a query is open, since the tree's folders change on every expand.
  const folderCandidates = useMemo(
    () =>
      worktreePath && hasNameFilterQuery
        ? prepareFolderMatchCandidates(candidates, listedFolders, worktreePath)
        : NO_CANDIDATES,
    [candidates, hasNameFilterQuery, listedFolders, worktreePath]
  )
  const nameMatches = useMemo(() => {
    if (!hasNameFilterQuery || !worktreePath) {
      return null
    }
    if (queryTooLarge) {
      return NO_NAME_MATCHES
    }
    if (loading) {
      return null
    }
    return findNameMatches({
      candidates,
      query,
      worktreePath,
      displayRootPath: displayRootPath ?? worktreePath,
      showDotfiles,
      limit: showAll ? null : previewLimit
    })
  }, [
    candidates,
    displayRootPath,
    hasNameFilterQuery,
    loading,
    previewLimit,
    query,
    queryTooLarge,
    showAll,
    showDotfiles,
    worktreePath
  ])
  const folderMatches = useMemo(() => {
    if (!hasNameFilterQuery || !worktreePath) {
      return null
    }
    if (queryTooLarge) {
      return NO_NAME_MATCHES
    }
    // File ancestors arrive with the file list. Listed folders can match before that.
    if (loading && folderCandidates.length === 0) {
      return null
    }
    return findNameMatches({
      candidates: folderCandidates,
      query,
      worktreePath,
      displayRootPath: displayRootPath ?? worktreePath,
      showDotfiles,
      limit: showAllFolders ? null : previewLimit,
      kind: 'folder'
    })
  }, [
    displayRootPath,
    folderCandidates,
    hasNameFilterQuery,
    loading,
    previewLimit,
    query,
    queryTooLarge,
    showAllFolders,
    showDotfiles,
    worktreePath
  ])
  const showAllNameMatches = useCallback(() => setShowAllQuery(query), [query])
  const showAllFolderMatches = useCallback(() => setShowAllFoldersQuery(query), [query])

  const nameQuerySkipped =
    hasNameFilterQuery && (queryTooLarge || nameFilterFiles.querySkipped === true)
  return {
    hasNameFilterQuery,
    nameFilterFiles,
    nameMatches,
    nameQuerySkipped,
    folderMatches,
    showingAllNames: showAll,
    showAllNameMatches,
    showingAllFolders: showAllFolders,
    showAllFolderMatches
  }
}
