import { useEffect, useMemo } from 'react'
import {
  listGitLabWorkItemsForSource,
  lookupGitLabWorkItemByPathForSource
} from '@/lib/work-items/gitlab/gitlab-work-item-source-lookup'
import { parseGitLabIssueOrMRLink } from '../../../../../shared/new-workspace/gitlab-links'
import { findLinkInText } from '#shared/text/link-in-text'
import { RESULT_LIMIT } from '@/lib/workspace/creation/smart-workspace-name-field-model'
import { useSourceSearchRecovery } from './use-source-search-recovery'
import type { useWorkItemSourceFoundation } from './use-work-item-source-foundation'

type Foundation = ReturnType<typeof useWorkItemSourceFoundation>

export function useSmartWorkspaceGitlabSearch({
  foundation,
  sourceQueryWithinLimit,
  shouldQueryGitlab
}: {
  foundation: Foundation
  sourceQueryWithinLimit: boolean
  shouldQueryGitlab: boolean
}) {
  const {
    debouncedQuery,
    disabled,
    gitlabEnabled,
    mode,
    repoBackedSearchTargets,
    mrStateFilter,
    setGitlabItems,
    setGitlabLoading
  } = foundation
  // Why: the project-internal /-/ separator excludes non-GitLab URLs.
  const parsedGlLink = useMemo(
    () =>
      sourceQueryWithinLimit ? findLinkInText(debouncedQuery, parseGitLabIssueOrMRLink) : null,
    [debouncedQuery, sourceQueryWithinLimit]
  )

  const searchScope = useMemo(
    () =>
      !disabled && shouldQueryGitlab && gitlabEnabled !== false
        ? { debouncedQuery, mode, repoBackedSearchTargets, mrStateFilter }
        : null,
    [
      disabled,
      shouldQueryGitlab,
      gitlabEnabled,
      debouncedQuery,
      mode,
      repoBackedSearchTargets,
      mrStateFilter
    ]
  )
  const { failed, setFailed, retry, takeRetry } = useSourceSearchRecovery(searchScope)

  useEffect(() => {
    if (!shouldQueryGitlab || disabled || gitlabEnabled === false) {
      // Why: the list effect below is the sole writer in GitLab mode without a URL.
      if (!shouldQueryGitlab || (parsedGlLink === null && mode !== 'gitlab')) {
        setGitlabItems([])
      }
      setGitlabLoading(false)
      return
    }
    if (parsedGlLink === null) {
      if (mode !== 'gitlab') {
        setGitlabItems([])
      }
      setGitlabLoading(false)
      return
    }
    let stale = false
    setFailed(false)
    setGitlabLoading(true)
    void Promise.allSettled(
      repoBackedSearchTargets.map((target) =>
        lookupGitLabWorkItemByPathForSource({
          repoPath: target.repo.path,
          repoId: target.repo.id,
          sourceContext: target.gitlabSourceContext,
          // Why: self-hosted URLs resolve against their pasted hostname, not gitlab.com.
          host: parsedGlLink.slug.host,
          path: parsedGlLink.slug.path,
          iid: parsedGlLink.number,
          type: parsedGlLink.type
        })
      )
    )
      .then((items) => {
        if (stale) {
          return
        }
        setFailed(items.some((item) => item.status === 'rejected'))
        setGitlabItems(
          items.flatMap((item) => (item.status === 'fulfilled' && item.value ? [item.value] : []))
        )
      })
      .catch(() => {
        if (!stale) {
          setFailed(true)
          setGitlabItems([])
        }
      })
      .finally(() => {
        if (!stale) {
          setGitlabLoading(false)
        }
      })
    return () => {
      stale = true
    }
  }, [
    disabled,
    mode,
    gitlabEnabled,
    parsedGlLink,
    repoBackedSearchTargets,
    takeRetry,
    setFailed,
    setGitlabItems,
    setGitlabLoading,
    shouldQueryGitlab
  ])

  useEffect(() => {
    if (!shouldQueryGitlab || disabled || gitlabEnabled === false) {
      if (!shouldQueryGitlab) {
        setGitlabItems([])
        setGitlabLoading(false)
      }
      return
    }
    if (repoBackedSearchTargets.length === 0) {
      setGitlabItems([])
      setGitlabLoading(false)
      return
    }
    if (parsedGlLink !== null) {
      return
    }
    let stale = false
    setFailed(false)
    setGitlabLoading(true)
    const retrying = takeRetry()
    const trimmedQuery = debouncedQuery.trim() || undefined
    // Why: empty-query list must not briefly paint the previous non-empty result set.
    if (trimmedQuery === undefined) {
      setGitlabItems([])
    }
    void Promise.allSettled(
      repoBackedSearchTargets.map((target) =>
        listGitLabWorkItemsForSource({
          repoPath: target.repo.path,
          repoId: target.repo.id,
          sourceContext: target.gitlabSourceContext,
          state: mrStateFilter,
          wakeWslDistro: retrying,
          page: 1,
          perPage: RESULT_LIMIT,
          query: trimmedQuery
        })
      )
    )
      .then((results) => {
        if (stale) {
          return
        }
        setFailed(
          results.some(
            (result) =>
              result.status === 'rejected' ||
              (result.value.error !== undefined && result.value.error.type !== 'not_found')
          )
        )
        setGitlabItems(
          results
            .flatMap((result) => (result.status === 'fulfilled' ? result.value.items : []))
            .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
            .slice(0, RESULT_LIMIT)
        )
      })
      .catch(() => {
        if (!stale) {
          setFailed(true)
          setGitlabItems([])
        }
      })
      .finally(() => {
        if (!stale) {
          setGitlabLoading(false)
        }
      })
    return () => {
      stale = true
    }
  }, [
    debouncedQuery,
    disabled,
    mode,
    mrStateFilter,
    gitlabEnabled,
    parsedGlLink,
    repoBackedSearchTargets,
    takeRetry,
    setFailed,
    setGitlabItems,
    setGitlabLoading,
    shouldQueryGitlab
  ])
  return { failed, retry }
}
