/** Local patch (item 188): Smart workspace source search for the built-in Matter task source. */
import { useEffect, useMemo } from 'react'
import { matterListIssues } from '@/runtime/matter/runtime-matter-client'
import { RESULT_LIMIT } from '@/lib/workspace/creation/smart-workspace-name-field-model'
import { useSourceSearchRecovery } from './use-source-search-recovery'
import type { useWorkItemSourceFoundation } from './use-work-item-source-foundation'

export function useSmartWorkspaceMatterSearch(
  foundation: ReturnType<typeof useWorkItemSourceFoundation>
) {
  const {
    matterSourceContext,
    matterStatus,
    mode,
    debouncedQuery,
    value,
    textOnly,
    matterIssues,
    matterAvailable,
    setMatterIssues,
    setMatterLoading
  } = foundation
  const searchableMode = mode === 'smart' || mode === 'matter'
  const query = searchableMode ? value.trim() || debouncedQuery.trim() : ''
  const scope = useMemo(
    () =>
      searchableMode &&
      matterSourceContext &&
      matterStatus?.connected &&
      matterAvailable &&
      !textOnly
        ? { query, contextKey: matterSourceContext.hostId }
        : null,
    [matterSourceContext, matterStatus?.connected, matterAvailable, searchableMode, textOnly, query]
  )
  const { setFailed: setMatterFailed, revision, failed, retry } = useSourceSearchRecovery(scope)
  useEffect(() => {
    if (!scope) {
      setMatterIssues([])
      setMatterLoading(false)
      return
    }
    setMatterFailed(false)
    setMatterLoading(true)
    let stale = false
    void matterListIssues({ search: scope.query || null, limit: RESULT_LIMIT }, matterSourceContext)
      .then((result) => {
        if (stale) {
          return
        }
        if (result.ok) {
          setMatterIssues(result.issues)
        } else {
          setMatterIssues([])
        }
      })
      .catch(() => {
        if (!stale) {
          setMatterFailed(true)
          setMatterIssues([])
        }
      })
      .finally(() => {
        if (!stale) {
          setMatterLoading(false)
        }
      })
    return () => {
      stale = true
    }
  }, [scope, revision, matterSourceContext, setMatterIssues, setMatterLoading, setMatterFailed])
  return { failed, retry, issues: matterIssues }
}
