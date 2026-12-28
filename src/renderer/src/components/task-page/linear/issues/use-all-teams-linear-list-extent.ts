import { useState } from 'react'
import type { LinearIssueAttributeFilter } from '#shared/linear/issue-attribute-filter'
import type { LinearWorkspaceSelection } from '#shared/linear/workspace-types'
import { linearListCacheKey } from '@/store/slices/linear/linear-cache'
import {
  normalizeListAttributeFilter,
  scopedLinearCacheKey,
  type LinearReadScope
} from '@/store/slices/linear/linear-slice-scope'
import { linearListExtent, type LinearListExtent } from '@/store/slices/linear/linear-team-choice'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { LINEAR_ITEM_LIMIT } from '../../task-page-source-context'

/** What the cache knows about the size of the list read without a team choice. */
export function useAllTeamsLinearListExtent(
  scope: LinearReadScope,
  workspaceId: LinearWorkspaceSelection | null | undefined,
  attributeFilter: LinearIssueAttributeFilter
): LinearListExtent {
  const listFilter =
    workspaceId === 'all' ? undefined : normalizeListAttributeFilter(attributeFilter)
  const listKeyAt = (limit: number): string =>
    scopedLinearCacheKey(scope, linearListCacheKey(workspaceId, 'all', limit, listFilter))
  const { contextKey } = scope
  const listKey = listKeyAt(LINEAR_ITEM_LIMIT)
  // Edits evict entries and refreshes can partly fail; neither may swap the rows on screen.
  const [known, setKnown] = useState<{
    contextKey: string
    listKey: string
    extent: LinearListExtent
  }>({ contextKey, listKey, extent: null })
  const sameList = known.contextKey === contextKey && known.listKey === listKey
  const knownExtent = sameList ? known.extent : null
  const extent = useAppStoreKey('linearListCache', (cache) =>
    linearListExtent(LINEAR_ITEM_LIMIT, (limit) => cache[listKeyAt(limit)]?.data, knownExtent)
  )
  if (!sameList || known.extent !== extent) {
    setKnown({ contextKey, listKey, extent })
  }
  return extent
}
