import type { Dispatch, SetStateAction } from 'react'
import { useCallback, useMemo, useState } from 'react'
import {
  useRuntimeFileListForWorktree,
  type RuntimeFileListState
} from '@/components/file-actions/quick-open/quick-open-file-list'
import {
  getFileExplorerNameFilterTokens,
  isFileExplorerNameFilterQueryTooLarge,
  type FileExplorerNameFilterProjectionSource
} from '../tree/file-explorer-name-filter-projection'
import { normalizeRelativePath } from '../../../../../../shared/file-access/cross-platform-path'
import {
  createFileNameFilterMatcher,
  prepareFileNameFilterPaths
} from '../../../../../../shared/file-listing/file-name-filter-tokens'

type UseFileExplorerNameFilterResult = {
  nameFilterQuery: string
  setNameFilterQuery: Dispatch<SetStateAction<string>>
  nameFilterCollapsedPaths: Set<string>
  setNameFilterCollapsedPaths: Dispatch<SetStateAction<Set<string>>>
  hasNameFilter: boolean
  hasNameFilterQuery: boolean
  nameFilterFiles: RuntimeFileListState
  nameFilterSource: FileExplorerNameFilterProjectionSource | null
  handleClearNameFilter: () => void
}

export function useFileExplorerNameFilter({
  isFilesViewActive,
  activeWorktreeId,
  worktreePath
}: {
  isFilesViewActive: boolean
  activeWorktreeId: string | null
  worktreePath: string | null
}): UseFileExplorerNameFilterResult {
  const [nameFilterQuery, setNameFilterQuery] = useState('')
  const [nameFilterCollapsedPaths, setNameFilterCollapsedPaths] = useState<Set<string>>(
    () => new Set()
  )
  const hasNameFilterQuery = nameFilterQuery.trim().length > 0
  const nameFilterQueryTooLarge = useMemo(
    () => isFileExplorerNameFilterQueryTooLarge(nameFilterQuery),
    [nameFilterQuery]
  )
  const hasNameFilter = isFilesViewActive && hasNameFilterQuery
  // Clear on deactivation during render so the tree never commits stale filter collapses.
  const [prevHasNameFilter, setPrevHasNameFilter] = useState(hasNameFilter)
  if (prevHasNameFilter !== hasNameFilter) {
    setPrevHasNameFilter(hasNameFilter)
    if (!hasNameFilter && nameFilterCollapsedPaths.size > 0) {
      setNameFilterCollapsedPaths(new Set())
    }
  }
  const nameFilterFiles = useRuntimeFileListForWorktree({
    enabled: hasNameFilter && !nameFilterQueryTooLarge,
    worktreeId: activeWorktreeId,
    query: nameFilterQuery,
    hostFilterWhenCapped: true
  })
  const searchablePaths = useMemo(
    () =>
      prepareFileNameFilterPaths(
        nameFilterFiles.files.map((path) => normalizeRelativePath(path, worktreePath))
      ),
    [nameFilterFiles.files, worktreePath]
  )
  const matchingPaths = useMemo(() => {
    const tokens = getFileExplorerNameFilterTokens(nameFilterQuery)
    if (tokens.length === 0) {
      return []
    }
    const matchesName = createFileNameFilterMatcher(tokens)
    return searchablePaths
      .filter(({ lowerPath, composedPath }) => matchesName(lowerPath, composedPath))
      .map(({ path }) => path)
  }, [nameFilterQuery, searchablePaths])
  const nameFilterSource = useMemo(
    () =>
      hasNameFilter
        ? {
            query: nameFilterQuery,
            operationOwner: nameFilterFiles.operationOwner,
            relativePaths: nameFilterQueryTooLarge
              ? []
              : nameFilterFiles.loading
                ? null
                : matchingPaths
          }
        : null,
    [
      hasNameFilter,
      matchingPaths,
      nameFilterFiles.loading,
      nameFilterFiles.operationOwner,
      nameFilterQuery,
      nameFilterQueryTooLarge
    ]
  )
  const handleClearNameFilter = useCallback(() => {
    setNameFilterQuery('')
  }, [setNameFilterQuery])

  return {
    nameFilterQuery,
    setNameFilterQuery,
    nameFilterCollapsedPaths,
    setNameFilterCollapsedPaths,
    hasNameFilter,
    hasNameFilterQuery,
    nameFilterFiles,
    nameFilterSource,
    handleClearNameFilter
  }
}
