import { useMemo } from 'react'
import type { SearchResult } from '../../../../../../shared/file-search/code-search-types'
import type { FileSearchError } from '@/store/slices/editor/types/file-search-worktree-state'
import type { SearchRow } from '../content-search/search-rows'
import {
  createCombinedSearchRows,
  findSelectableCombinedSearchIndex,
  type CombinedSearchRowModel
} from './combined-search-rows'
import type { NameMatchResults } from './name-match-results'

export function useCombinedSearchRowModel({
  names,
  nameQuerySkipped,
  textIntent,
  canSearchText,
  textResult,
  textRows,
  textPending,
  namesError,
  textError,
  textNotice
}: {
  names: (NameMatchResults & { truncated?: boolean }) | null
  nameQuerySkipped: boolean
  textIntent: boolean
  canSearchText: boolean
  textResult: SearchResult | null
  textRows: readonly SearchRow[]
  textPending: boolean
  namesError: string | null
  textError: FileSearchError | null
  textNotice: string | null
}): { model: CombinedSearchRowModel; hasOptions: boolean } {
  const model = useMemo(
    () =>
      createCombinedSearchRows({
        names,
        nameQuerySkipped,
        textIntent,
        canSearchText,
        textResult,
        textRows,
        textPending,
        namesError,
        textError,
        textNotice
      }),
    [
      canSearchText,
      nameQuerySkipped,
      names,
      namesError,
      textError,
      textIntent,
      textNotice,
      textPending,
      textResult,
      textRows
    ]
  )
  // Head rows come first and are few, so this stops at the first option without walking text rows.
  const hasOptions = useMemo(() => findSelectableCombinedSearchIndex(model, 0, 1) !== -1, [model])
  return { model, hasOptions }
}
