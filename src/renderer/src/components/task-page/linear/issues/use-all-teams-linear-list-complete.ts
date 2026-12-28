import { useState } from 'react'
import type { LinearIssueAttributeFilter } from '#shared/linear/issue-attribute-filter'
import type { LinearWorkspaceSelection } from '#shared/linear/workspace-types'
import { linearListCacheKey } from '@/store/slices/linear/linear-cache'
import {
  normalizeListAttributeFilter,
  scopedLinearCacheKey,
  type LinearReadScope
} from '@/store/slices/linear/linear-slice-scope'
import { linearListCompleteness } from '@/store/slices/linear/linear-team-choice'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { LINEAR_ITEM_LIMIT } from '../../task-page-source-context'

/** Whether the list read without a team choice is known to hold every issue. */
export function useAllTeamsLinearListComplete(
  scope: LinearReadScope,
  workspaceId: LinearWorkspaceSelection | null | undefined,
  attributeFilter: LinearIssueAttributeFilter
): boolean {
  const listKey = scopedLinearCacheKey(
    scope,
    linearListCacheKey(
      workspaceId,
      'all',
      LINEAR_ITEM_LIMIT,
      workspaceId === 'all' ? undefined : normalizeListAttributeFilter(attributeFilter)
    )
  )
  const cached = useAppStoreKey('linearListCache', (cache) =>
    linearListCompleteness(cache[listKey]?.data)
  )
  const { contextKey } = scope
  // Edits evict the entry and refreshes can partly fail; neither may swap the rows on screen.
  const [known, setKnown] = useState({ contextKey, listKey, complete: cached })
  const sameList = known.contextKey === contextKey && known.listKey === listKey
  const complete = cached ?? (sameList ? known.complete : null)
  if (!sameList || known.complete !== complete) {
    setKnown({ contextKey, listKey, complete })
  }
  return complete === true
}
