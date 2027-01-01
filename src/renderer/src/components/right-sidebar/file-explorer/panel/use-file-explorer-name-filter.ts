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
  prepareNameMatchCandidates,
  type NameMatchCandidates,
  type NameMatchResults
} from '../combined-search/name-match-results'
import { useFileExplorerWorkspaceScope } from './file-explorer-workspace-context'

const NO_NAME_MATCHES: NameMatchResults = { total: 0, matches: [] }
const NO_CANDIDATES: NameMatchCandidates = []

type UseFileExplorerNameFilterResult = {
  hasNameFilterQuery: boolean
  nameFilterFiles: RuntimeFileListState
  /** null while the listing for this query is loading. */
  nameMatches: NameMatchResults | null
  /** Too large to list here or on the host, so an empty result describes no search. */
  nameQuerySkipped: boolean
  /** Show all is on for this query, so `nameMatches` lists every match. */
  showingAllNames: boolean
  showAllNameMatches: () => void
}

/** Name half of the combined search: the same listing request as the old name filter, projected to flat ranked rows. */
export function useFileExplorerNameFilter({
  query,
  activeWorktreeId,
  worktreePath,
  displayRootPath,
  showDotfiles,
  remotePreviewLimit = NAME_MATCH_PREVIEW_LIMIT,
  refreshNonce = 0
}: {
  query: string
  activeWorktreeId: string | null
  worktreePath: string | null
  displayRootPath: string | null
  showDotfiles: boolean
  /** Legacy remote listings can include ignored paths that consume preview slots. */
  remotePreviewLimit?: number
  refreshNonce?: number
}): UseFileExplorerNameFilterResult {
  const explorerScope = useFileExplorerWorkspaceScope()
  const hasNameFilterQuery = query.trim().length > 0
  const queryTooLarge = useMemo(() => isNameFilterQueryTooLarge(query), [query])
  const nameFilterFiles = useRuntimeFileListForWorktree({
    enabled: hasNameFilterQuery && !queryTooLarge,
    worktreeId: activeWorktreeId,
    folderHostId: explorerScope?.hostId,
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
  const showAllNameMatches = useCallback(() => setShowAllQuery(query), [query])

  const nameQuerySkipped =
    hasNameFilterQuery && (queryTooLarge || nameFilterFiles.querySkipped === true)
  return {
    hasNameFilterQuery,
    nameFilterFiles,
    nameMatches,
    nameQuerySkipped,
    showingAllNames: showAll,
    showAllNameMatches
  }
}
