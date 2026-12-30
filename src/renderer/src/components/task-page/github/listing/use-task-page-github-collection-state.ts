import { useState, useCallback, useMemo, useSyncExternalStore, type SetStateAction } from 'react'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { appStoreActions } from '@/store/actions'
import type { GitHubWorkItem } from '../../../../../../shared/github/work-items/work-item-types'
import {
  limitWorkItems,
  sortWorkItemsByRecency
} from '../../../../../../shared/work-items/work-item-order'
import { stripRepoQualifiers } from '../../../../../../shared/work-items/task-query'
import type { GitHubSourceCollections } from '@/store/github/sources/source-collections'
import { githubCollectionScope } from '@/store/github/sources/source-preference-ownership'
import { getTaskPageRepoSourceContext } from '../../../../lib/work-items/task-repo-source-context'
import { buildTaskPageGitHubResumeContextKey } from '@/store/github/sources/task-page-github-resume-cache'

const UNVERIFIED_LANDING_PAGE: ReadonlySet<number> = new Set([0])

type CollectionInput = {
  collections: GitHubSourceCollections
  selectedRepos: Repo[]
  initialTaskQuery: string
  selectedReposKey: string
  appliedTaskSearch: string
  githubPageSize: number
  githubPerRepoPageLimit: number
}

/** Mounted pages and speculative bounds belong to the selected collection; provider estimates stay in the store. */
export function useTaskPageGitHubCollectionState(input: CollectionInput) {
  const {
    collections,
    selectedRepos,
    selectedReposKey,
    initialTaskQuery,
    appliedTaskSearch,
    githubPageSize,
    githubPerRepoPageLimit
  } = input
  const githubResumeContextKey = buildTaskPageGitHubResumeContextKey({
    selectedReposKey,
    query: appliedTaskSearch.trim(),
    pageSize: githubPageSize
  })
  // Null slots permit direct numbered-page loading without reading intermediate pages.
  const [pageState, setPageState] = useState(() => {
    const empty: (GitHubWorkItem[] | null)[] = [[]]
    const trimmed = initialTaskQuery.trim()
    const merged: GitHubWorkItem[] = []
    for (const r of selectedRepos) {
      const cached = appStoreActions.getCachedWorkItems(
        r.id,
        githubPerRepoPageLimit,
        trimmed,
        r.path,
        getTaskPageRepoSourceContext(r, 'github')
      )
      if (cached) {
        merged.push(...cached)
      }
    }
    if (merged.length === 0) {
      return { key: githubResumeContextKey, value: empty, incompletePages: UNVERIFIED_LANDING_PAGE }
    }
    const page0 = limitWorkItems(
      sortWorkItemsByRecency(merged, (item) => item),
      githubPageSize
    )
    return { key: githubResumeContextKey, value: [page0], incompletePages: UNVERIFIED_LANDING_PAGE }
  })
  const pages = useMemo(
    () => (pageState.key === githubResumeContextKey ? pageState.value : []),
    [githubResumeContextKey, pageState]
  )
  const incompletePages =
    pageState.key === githubResumeContextKey ? pageState.incompletePages : UNVERIFIED_LANDING_PAGE
  const setPages = useCallback(
    (
      update: SetStateAction<(GitHubWorkItem[] | null)[]>,
      updateIncompletePages?: SetStateAction<ReadonlySet<number>>
    ) =>
      setPageState((previous) => {
        const sameContext = previous.key === githubResumeContextKey
        const incomplete = sameContext ? previous.incompletePages : UNVERIFIED_LANDING_PAGE
        return {
          key: githubResumeContextKey,
          value: typeof update === 'function' ? update(sameContext ? previous.value : []) : update,
          incompletePages:
            typeof updateIncompletePages === 'function'
              ? updateIncompletePages(incomplete)
              : (updateIncompletePages ?? incomplete)
        }
      }),
    [githubResumeContextKey]
  )
  const countKey = collections.countKey(
    selectedRepos.map((repo) =>
      githubCollectionScope(repo, getTaskPageRepoSourceContext(repo, 'github'))
    ),
    stripRepoQualifiers(appliedTaskSearch.trim()),
    githubPerRepoPageLimit
  )
  const speculativeKey = JSON.stringify([countKey, selectedReposKey])
  const knownCount = useSyncExternalStore(
    collections.subscribe,
    () => collections.count(countKey)?.totalPages ?? null
  )
  const [countState, setCountState] = useState<{ key: string; value: number | null }>({
    key: speculativeKey,
    value: null
  })
  const countedTotalPages =
    knownCount && knownCount > 0
      ? knownCount
      : ((countState.key === speculativeKey ? countState.value : null) ?? knownCount)
  const setCountedTotalPages = useCallback(
    (update: SetStateAction<number | null>) =>
      setCountState((previous) => ({
        key: speculativeKey,
        value:
          typeof update === 'function'
            ? update(knownCount ?? (previous.key === speculativeKey ? previous.value : null))
            : update
      })),
    [speculativeKey, knownCount]
  )
  return {
    githubResumeContextKey,
    pages,
    incompletePages,
    setPages,
    countedTotalPages,
    setCountedTotalPages
  }
}
