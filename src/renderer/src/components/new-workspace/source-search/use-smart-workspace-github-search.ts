import { useEffect, useMemo, useRef } from 'react'
import { useAppStore } from '@/store'
import {
  isBareNumberQuery,
  normalizeGitHubLinkQuery,
  withNumberedItemsFirst
} from '../../../../../shared/new-workspace/github-links'
import {
  findGitHubIssueOrPRLinkInText,
  parseGitHubIssueOrPRLink
} from '../../../../../shared/github/repositories/links'
import {
  lookupGitHubWorkItemByOwnerRepoForSource,
  lookupGitHubWorkItemForSource
} from '@/lib/work-items/github/github-work-item-source-lookup'
import { lookupSmartGitHubSubmitItem } from '@/lib/work-items/github/smart-github-submit'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import { RESULT_LIMIT } from '@/lib/workspace/creation/smart-workspace-name-field-model'
import { resolveSmartWorkspaceGithubDirectLink } from './smart-workspace-github-direct-link'
import { useSourceSearchRecovery } from './use-source-search-recovery'
import type { useWorkItemSourceFoundation } from './use-work-item-source-foundation'

type Foundation = ReturnType<typeof useWorkItemSourceFoundation>

export function useSmartWorkspaceGithubSearch({
  foundation,
  sourceQueryWithinLimit,
  shouldQueryGithub
}: {
  foundation: Foundation
  sourceQueryWithinLimit: boolean
  shouldQueryGithub: boolean
}) {
  const {
    debouncedQuery,
    disabled,
    handledCrossRepoUrlRef,
    repoSlugCacheRef,
    crossRepoSwitchTarget,
    repoBackedSearchTargets,
    selectedRepo,
    githubSourceContext,
    repos,
    getCachedWorkItems,
    fetchWorkItems,
    fetchWorkItemsAcrossRepos,
    setGithubItems,
    setGithubLoading,
    setCrossRepoPrompt
  } = foundation
  const normalizedGhQuery = useMemo(
    () => normalizeGitHubLinkQuery(sourceQueryWithinLimit ? debouncedQuery : ''),
    [debouncedQuery, sourceQueryWithinLimit]
  )
  const parsedGhLink = useMemo(
    () => (sourceQueryWithinLimit ? findGitHubIssueOrPRLinkInText(debouncedQuery) : null),
    [debouncedQuery, sourceQueryWithinLimit]
  )

  const searchScope = useMemo(
    () =>
      !disabled && shouldQueryGithub
        ? {
            debouncedQuery,
            repoBackedSearchTargets,
            selectedRepo,
            githubSourceContext,
            repos,
            crossRepoSwitchTarget
          }
        : null,
    [
      disabled,
      shouldQueryGithub,
      debouncedQuery,
      repoBackedSearchTargets,
      selectedRepo,
      githubSourceContext,
      repos,
      crossRepoSwitchTarget
    ]
  )
  const { failed, setFailed, retry, takeRetry } = useSourceSearchRecovery(searchScope)

  // The shown link whose resolve settled, answered or refused: a background re-run of it never wakes.
  const settledLinkQueryRef = useRef<string | null>(null)
  useEffect(() => {
    setFailed(false)
    // Typing anything else ends it, so pasting the same link again is a new act.
    if (settledLinkQueryRef.current !== debouncedQuery.trim()) {
      settledLinkQueryRef.current = null
    }
    if (disabled || !shouldQueryGithub) {
      setCrossRepoPrompt(null)
      setGithubItems([])
      setGithubLoading(false)
      return
    }
    let stale = false
    // Why: clearing the field must not briefly paint the previous non-empty results.
    if (debouncedQuery.trim() === '') {
      setGithubItems([])
    }
    const retrying = takeRetry()
    const directNumber = parsedGhLink?.number ?? normalizedGhQuery.directNumber
    const directLink = parsedGhLink
    if (directLink !== null && handledCrossRepoUrlRef.current !== debouncedQuery.trim()) {
      setGithubLoading(true)
      const linkQuery = debouncedQuery.trim()
      void resolveSmartWorkspaceGithubDirectLink({
        directLink,
        crossRepoSwitchTarget,
        repoBackedSearchTargets,
        selectedRepo,
        githubSourceContext,
        repos,
        repoSlugCache: repoSlugCacheRef.current,
        handledCrossRepoUrlRef,
        query: linkQuery,
        offerSwitch: parseGitHubIssueOrPRLink(linkQuery) !== null,
        wake: retrying || settledLinkQueryRef.current !== linkQuery
      })
        .then((result) => {
          if (stale) {
            return
          }
          setGithubItems(result.items)
          if (result.prompt) {
            setCrossRepoPrompt(result.prompt)
          }
        })
        .catch(() => {
          if (!stale) {
            setFailed(true)
            setGithubItems([])
          }
        })
        .finally(() => {
          // A superseded link's late answer must not mark the shown one settled.
          if (!stale) {
            settledLinkQueryRef.current = linkQuery
            setGithubLoading(false)
          }
        })
      return () => {
        stale = true
      }
    }
    let cachedItems: readonly GitHubWorkItem[] = []
    let numberedRead: Promise<{ failed: boolean; items: GitHubWorkItem[] }> = Promise.resolve({
      failed: false,
      items: []
    })
    const showWithNumbered = (numbered: GitHubWorkItem[], matches: readonly GitHubWorkItem[]) =>
      setGithubItems(withNumberedItemsFirst(numbered, matches).slice(0, RESULT_LIMIT))
    if (directNumber !== null) {
      setGithubLoading(true)
      const intent =
        directLink !== null
          ? {
              kind: 'link' as const,
              owner: directLink.slug.owner,
              repo: directLink.slug.repo,
              ...(directLink.slug.host ? { host: directLink.slug.host } : {}),
              number: directLink.number,
              type: directLink.type
            }
          : { kind: 'hash-number' as const, number: directNumber }
      numberedRead = Promise.allSettled(
        repoBackedSearchTargets.map((target) =>
          lookupSmartGitHubSubmitItem({
            repoPath: target.repo.path,
            repoId: target.repo.id,
            sourceContext: target.githubSourceContext,
            intent,
            wakeWslDistro: retrying,
            workItem: lookupGitHubWorkItemForSource,
            workItemByOwnerRepo: lookupGitHubWorkItemByOwnerRepoForSource
          })
        )
      ).then((items) => ({
        failed: items.some((item) => item.status === 'rejected'),
        items: items
          .flatMap((item) => (item.status === 'fulfilled' && item.value ? [item.value] : []))
          .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
          .slice(0, RESULT_LIMIT)
      }))
      if (!isBareNumberQuery(debouncedQuery)) {
        void numberedRead.then((numbered) => {
          if (!stale) {
            setFailed(numbered.failed)
            setGithubItems(numbered.items)
            setGithubLoading(false)
          }
        })
        return () => {
          stale = true
        }
      }
      // Shown before the slower text search; a miss keeps the held rows until that search settles.
      void numberedRead.then((numbered) => {
        if (!stale && numbered.items.length > 0) {
          showWithNumbered(numbered.items, cachedItems)
        }
      })
    }

    const trimmed = normalizedGhQuery.query.trim()
    const query = trimmed ? normalizedGhQuery.query : ''
    // Why: a search held by a pending source save is obsolete, not empty; re-read once it settles, unless cleaned up.
    const controller = new AbortController()
    const readCurrent = <T>(read: () => Promise<T | undefined>) =>
      useAppStore.getState().githubSourceCollections.readCurrent(
        repoBackedSearchTargets.map((target) => target.repo),
        read,
        controller.signal
      )
    let partial = false
    const searchOptions = {
      ...(retrying ? { force: true, noCache: true, wakeWslDistro: true } : {}),
      onPartial: () => {
        partial = true
      }
    }
    const showNumberedAfterFailure = async () => {
      const numbered = await numberedRead
      if (!stale) {
        setFailed(true)
        setGithubItems(numbered.items)
      }
    }
    if (repoBackedSearchTargets.length === 1) {
      const target = repoBackedSearchTargets[0]
      const cached = getCachedWorkItems(
        target.repo.id,
        RESULT_LIMIT,
        query,
        target.repo.path,
        target.githubSourceContext
      )
      if (cached) {
        cachedItems = cached
        setGithubItems(cached.slice(0, RESULT_LIMIT))
        setGithubLoading(false)
      } else {
        setGithubLoading(true)
      }
      void readCurrent(() =>
        fetchWorkItems(target.repo.id, target.repo.path, RESULT_LIMIT, query, {
          ...searchOptions,
          sourceContext: target.githubSourceContext
        })
      )
        .then(async (items) => {
          const numbered = await numberedRead
          if (!stale && items) {
            setFailed(partial || numbered.failed)
            showWithNumbered(numbered.items, items)
          }
        })
        .catch(showNumberedAfterFailure)
        .finally(() => {
          if (!stale) {
            setGithubLoading(false)
          }
        })
    } else {
      setGithubLoading(true)
      void readCurrent(() =>
        fetchWorkItemsAcrossRepos(
          repoBackedSearchTargets.map((target) => ({
            repoId: target.repo.id,
            path: target.repo.path,
            executionHostId: target.repo.executionHostId,
            sourceContext: target.githubSourceContext
          })),
          RESULT_LIMIT,
          RESULT_LIMIT,
          query,
          searchOptions
        )
      )
        .then(async (result) => {
          const numbered = await numberedRead
          if (!stale && result) {
            setFailed(
              partial || numbered.failed || (result.requestFailureCount ?? result.failedCount) > 0
            )
            showWithNumbered(numbered.items, result.items)
          }
        })
        .catch(showNumberedAfterFailure)
        .finally(() => {
          if (!stale) {
            setGithubLoading(false)
          }
        })
    }
    return () => {
      stale = true
      controller.abort()
    }
  }, [
    debouncedQuery,
    disabled,
    fetchWorkItems,
    fetchWorkItemsAcrossRepos,
    getCachedWorkItems,
    normalizedGhQuery,
    parsedGhLink,
    repos,
    repoBackedSearchTargets,
    githubSourceContext,
    selectedRepo,
    crossRepoSwitchTarget,
    shouldQueryGithub,
    handledCrossRepoUrlRef,
    repoSlugCacheRef,
    takeRetry,
    setFailed,
    setCrossRepoPrompt,
    setGithubItems,
    setGithubLoading
  ])
  return { failed, retry }
}
