import { useEffect, useState } from 'react'
import {
  type EditorTabViewStateOwner,
  EditorViewStateCache,
  setWithLRU
} from '@/lib/editor/view-state/editor-view-state-cache'
import type { CsvDelimiterChoice } from './csv-delimiter-picker'
import type { CsvInspectionSort } from './editing/csv-inspection'

type CsvViewState = {
  delimiterChoice: CsvDelimiterChoice
  filter: string
  sort: CsvInspectionSort | null
}

// Preserve CSV filter/sort/delimiter across hidden worktree parking remounts.
const csvViewStateCache = new EditorViewStateCache<CsvViewState>()

export function useCsvViewState(
  viewStateKey: string,
  viewStateOwner: EditorTabViewStateOwner | undefined
) {
  const [delimiterChoice, setDelimiterChoice] = useState<CsvDelimiterChoice>(
    () => csvViewStateCache.get(viewStateKey)?.delimiterChoice ?? 'auto'
  )
  const [filter, setFilter] = useState(() => csvViewStateCache.get(viewStateKey)?.filter ?? '')
  const [sort, setSort] = useState<CsvInspectionSort | null>(
    () => csvViewStateCache.get(viewStateKey)?.sort ?? null
  )
  useEffect(() => {
    if (delimiterChoice === 'auto' && filter === '' && sort === null) {
      csvViewStateCache.delete(viewStateKey)
    } else {
      setWithLRU(
        csvViewStateCache,
        viewStateKey,
        { delimiterChoice, filter, sort },
        undefined,
        viewStateOwner
      )
    }
  }, [delimiterChoice, filter, sort, viewStateKey, viewStateOwner])
  return { delimiterChoice, setDelimiterChoice, filter, setFilter, sort, setSort }
}
