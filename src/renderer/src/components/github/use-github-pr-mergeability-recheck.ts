import { useEffect, useLayoutEffect, useReducer, useRef, type RefObject } from 'react'
import {
  isGitHubMergeabilityComputing,
  type GitHubPRMergeStateInput
} from '../../../../shared/github/pull-requests/merge/pull-request-merge-state'
import { parseGitHubIssueOrPRLink } from '../../../../shared/github/repositories/links'
import type { TaskSourceContext } from '../../../../shared/work-items/task-source-context'
import { lookupGitHubWorkItemByOwnerRepoForSource } from '@/lib/work-items/github/github-work-item-source-lookup'
import {
  githubPRMergeabilityRecheck,
  type GitHubPRMergeabilityFields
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
): Promise<GitHubPRMergeabilityFields | null> {
  const link = parseGitHubIssueOrPRLink(target.url)
  if (!link || link.type !== 'pr' || !target.repoId) {
    return null
  }
  const item = await lookupGitHubWorkItemByOwnerRepoForSource({
    repoPath: target.repoPath ?? '',
    repoId: target.repoId,
    sourceContext: target.sourceContext,
    owner: link.slug.owner,
    repo: link.slug.repo,
    ...(link.slug.host ? { host: link.slug.host } : {}),
    number: link.number,
    type: 'pr'
  })
  return item ? { mergeable: item.mergeable, mergeStateStatus: item.mergeStateStatus } : null
}

/**
 * While GitHub is still computing this PR's mergeability and the surface is on screen, joins the
 * one shared bounded re-read for the PR and returns its answer to overlay on the surface's data.
 */
export function useGitHubPRMergeabilityRecheck(
  item: GitHubPRMergeStateInput | null,
  target: GitHubPRMergeabilityReadTarget | null,
  elementRef: RefObject<HTMLElement | null>
): GitHubPRMergeabilityFields | null {
  const key =
    item && target?.repoId && isGitHubMergeabilityComputing(item)
      ? target.url.trim().toLowerCase()
      : null
  const [, rerender] = useReducer((n: number) => n + 1, 0)
  const targetRef = useRef(target)
  useLayoutEffect(() => {
    targetRef.current = target
  })
  useEffect(() => {
    if (!key) {
      return
    }
    installResumeOnVisible()
    return githubPRMergeabilityRecheck.subscribe(key, {
      read: () => (targetRef.current ? readMergeability(targetRef.current) : Promise.resolve(null)),
      isVisible: () => isOnScreen(elementRef.current),
      onResolved: rerender
    })
  }, [key, elementRef])
  return key ? githubPRMergeabilityRecheck.resolved(key) : null
}
