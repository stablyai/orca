import { useEffect, useLayoutEffect, useRef, useSyncExternalStore, type RefObject } from 'react'
import {
  isGitHubMergeabilityComputing,
  type GitHubPRMergeStateInput
} from '../../../../shared/github/pull-requests/merge/pull-request-merge-state'
import { parseGitHubIssueOrPRLink } from '../../../../shared/github/repositories/links'
import type { TaskSourceContext } from '../../../../shared/work-items/task-source-context'
import { lookupGitHubWorkItemByOwnerRepoForSource } from '@/lib/work-items/github/github-work-item-source-lookup'
import { getTaskPageRepoSourceContext } from '@/lib/work-items/task-repo-source-context'
import {
  githubPRMergeabilityRecheck,
  sameHead,
  type GitHubPRMergeabilityFields,
  type GitHubPRMergeabilityRead
} from './github-pr-mergeability-recheck'

export type GitHubPRMergeabilityReadTarget = {
  url: string
  repoPath: string | null
  repoId: string | null
  sourceContext?: TaskSourceContext | null
}

let resumeInstalled = false

function installResumeOnVisible(): void {
  if (resumeInstalled || typeof document === 'undefined') {
    return
  }
  resumeInstalled = true
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      githubPRMergeabilityRecheck.resume()
    }
  })
}

function isOnScreen(element: HTMLElement | null): boolean {
  if (!element?.isConnected || document.visibilityState !== 'visible') {
    return false
  }
  if (typeof element.checkVisibility === 'function' && !element.checkVisibility()) {
    return false
  }
  const rect = element.getBoundingClientRect()
  return (
    rect.width > 0 &&
    rect.height > 0 &&
    rect.bottom > 0 &&
    rect.right > 0 &&
    rect.top < window.innerHeight &&
    rect.left < window.innerWidth
  )
}

async function readMergeability(
  target: GitHubPRMergeabilityReadTarget
): Promise<GitHubPRMergeabilityRead | null> {
  const link = parseGitHubIssueOrPRLink(target.url)
  if (!link || link.type !== 'pr' || !target.repoId) {
    return null
  }
  const { useAppStore } = await import('@/store/index')
  const repo = useAppStore.getState().repos.find((row) => row.id === target.repoId)
  const item = await lookupGitHubWorkItemByOwnerRepoForSource({
    repoPath: target.repoPath || repo?.path || '',
    repoId: target.repoId,
    // A runtime-owned repo is read on its owner host even when the surface has no source context.
    sourceContext: target.sourceContext ?? getTaskPageRepoSourceContext(repo, 'github'),
    owner: link.slug.owner,
    repo: link.slug.repo,
    ...(link.slug.host ? { host: link.slug.host } : {}),
    number: link.number,
    type: 'pr'
  })
  return item
    ? {
        mergeable: item.mergeable,
        mergeStateStatus: item.mergeStateStatus,
        ...(item.headSha ? { headSha: item.headSha } : {})
      }
    : null
}

/**
 * While GitHub is still computing this PR's mergeability and the surface is on screen, joins the
 * one shared bounded re-read for the PR and returns its answer to overlay on the surface's data.
 */
export function useGitHubPRMergeabilityRecheck(
  item: (GitHubPRMergeStateInput & { headSha?: string | null }) | null,
  target: GitHubPRMergeabilityReadTarget | null,
  elementRef: RefObject<HTMLElement | null>
): GitHubPRMergeabilityFields | null {
  const key =
    item && target?.repoId && isGitHubMergeabilityComputing(item)
      ? target.url.trim().toLowerCase()
      : null
  const headSha = item?.headSha ?? undefined
  const resolved = useSyncExternalStore(
    (listener) => githubPRMergeabilityRecheck.onChange(listener),
    () => (key ? githubPRMergeabilityRecheck.resolved(key) : null)
  )
  const targetRef = useRef(target)
  useLayoutEffect(() => {
    targetRef.current = target
  })
  useEffect(() => {
    if (!key) {
      return
    }
    installResumeOnVisible()
    const unsubscribe = githubPRMergeabilityRecheck.subscribe(
      key,
      {
        read: () =>
          targetRef.current ? readMergeability(targetRef.current) : Promise.resolve(null),
        isVisible: () => isOnScreen(elementRef.current)
      },
      headSha
    )
    // A surface scrolled or switched into view resumes a re-check that found nothing on screen.
    const element = elementRef.current
    const observer =
      element && typeof IntersectionObserver !== 'undefined'
        ? new IntersectionObserver((entries) => {
            if (entries.some((entry) => entry.isIntersecting)) {
              githubPRMergeabilityRecheck.resume()
            }
          })
        : null
    if (element) {
      observer?.observe(element)
    }
    return () => {
      observer?.disconnect()
      unsubscribe()
    }
  }, [key, headSha, elementRef])
  return resolved && sameHead(resolved, headSha)
    ? { mergeable: resolved.mergeable, mergeStateStatus: resolved.mergeStateStatus }
    : null
}
