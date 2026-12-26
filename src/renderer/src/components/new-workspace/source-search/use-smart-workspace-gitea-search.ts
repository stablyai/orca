import { useEffect, useState } from 'react'
import { giteaApiFor } from '@/runtime/repository-gitea/gitea-owner-api'
import { giteaTaskRepoScope } from '@/components/task-page/gitea/use-task-page-gitea-list'
import { getTaskPageRepoSourceContext } from '@/lib/work-items/task-repo-source-context'
import type { SmartWorkspaceGiteaItem } from '../../../../../shared/new-workspace/smart-workspace-source-results'
import { RESULT_LIMIT } from '@/lib/workspace/creation/smart-workspace-name-field-model'
import type { useWorkItemSourceFoundation } from './use-work-item-source-foundation'

type Foundation = ReturnType<typeof useWorkItemSourceFoundation>

/** Lists open Gitea issues and PRs of the searched repos, matching the query server-side. */
export function useSmartWorkspaceGiteaSearch({
  foundation,
  shouldQueryGitea
}: {
  foundation: Foundation
  shouldQueryGitea: boolean
}): { giteaItems: SmartWorkspaceGiteaItem[]; giteaLoading: boolean } {
  const { debouncedQuery, giteaSearchRepoIds, repoBackedSearchTargets } = foundation
  const [giteaItems, setGiteaItems] = useState<SmartWorkspaceGiteaItem[]>([])
  const [giteaLoading, setGiteaLoading] = useState(false)

  useEffect(() => {
    const targets = repoBackedSearchTargets.filter(({ repo }) =>
      giteaSearchRepoIds.includes(repo.id)
    )
    if (!shouldQueryGitea || targets.length === 0) {
      setGiteaItems([])
      setGiteaLoading(false)
      return
    }
    let stale = false
    setGiteaLoading(true)
    const query = debouncedQuery.trim() || undefined
    // Why: an empty-query list must not briefly paint the previous query's rows.
    if (query === undefined) {
      setGiteaItems([])
    }
    void Promise.all(
      targets.map(({ repo }) => {
        const scope = giteaTaskRepoScope(repo)
        return giteaApiFor(scope)
          .listWorkItems({ ...scope, query, limit: RESULT_LIMIT })
          .then((items) =>
            items.map((item): SmartWorkspaceGiteaItem => ({
              ...item,
              repoId: repo.id,
              sourceContext: getTaskPageRepoSourceContext(repo, 'gitea', item)
            }))
          )
          .catch(() => [])
      })
    )
      .then((results) => {
        if (!stale) {
          setGiteaItems(
            results
              .flat()
              .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
              .slice(0, RESULT_LIMIT)
          )
        }
      })
      .finally(() => {
        if (!stale) {
          setGiteaLoading(false)
        }
      })
    return () => {
      stale = true
    }
  }, [debouncedQuery, giteaSearchRepoIds, repoBackedSearchTargets, shouldQueryGitea])

  return { giteaItems, giteaLoading }
}
