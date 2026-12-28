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
import type { LinearIssue } from '#shared/linear/issue-types'
import { LINEAR_ISSUE_LIST_MAX } from '#shared/linear/issue-read-limits'
import { LINEAR_ITEM_LIMIT } from '../../task-page-source-context'

const NO_ISSUES: LinearIssue[] = []

/** What the cache knows about the list read without a team choice: its size, and its loaded rows. */
export function useAllTeamsLinearList(
  scope: LinearReadScope,
  workspaceId: LinearWorkspaceSelection | null | undefined,
  attributeFilter: LinearIssueAttributeFilter
): { extent: LinearListExtent; issues: LinearIssue[] } {
  const listFilter =
    workspaceId === 'all' ? undefined : normalizeListAttributeFilter(attributeFilter)
  const listKeyAt = (limit: number): string =>
    scopedLinearCacheKey(scope, linearListCacheKey(workspaceId, 'all', limit, listFilter))
  const { contextKey } = scope
  const listKey = listKeyAt(LINEAR_ITEM_LIMIT)
  // Full caches evict entries and refreshes can partly fail; neither may swap the rows on screen.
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
  const issues = useAppStoreKey('linearListCache', (cache) => {
    let fullest = NO_ISSUES
    // A failed read is cached with fewer rows, or none, under its larger limit.
    for (
      let limit = LINEAR_ITEM_LIMIT;
      limit <= LINEAR_ISSUE_LIST_MAX;
      limit += LINEAR_ITEM_LIMIT
    ) {
      const items = cache[listKeyAt(limit)]?.data?.items
      if (items && items.length > fullest.length) {
        fullest = items
      }
    }
    return fullest
  })
  if (!sameList || known.extent !== extent) {
    setKnown({ contextKey, listKey, extent })
  }
  return { extent, issues }
}
