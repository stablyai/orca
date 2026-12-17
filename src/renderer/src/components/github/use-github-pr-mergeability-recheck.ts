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
  GitHubPRMergeabilityRecheck,
  type GitHubPRMergeabilityFields,
  type GitHubPRMergeabilityIdentity,
  type GitHubPRMergeabilityRead
} from '../../../../shared/github/pull-requests/merge/pull-request-mergeability-recheck'
import {
  getPRAutoRefreshCadenceForHost,
  subscribePRAutoRefreshCadence
} from '../../../../shared/source-control/hosted-review/review-refresh-policy'
import { getGitHubSourceRuntimeTarget } from '@/lib/work-items/github/github-source-runtime-context'

export type GitHubPRMergeabilityReadTarget = {
  url: string
  repoPath: string | null
  repoId: string | null
  sourceContext?: TaskSourceContext | null
}

export const githubPRMergeabilityRecheck = new GitHubPRMergeabilityRecheck()
const subscribeRecheck = (listener: () => void) => githubPRMergeabilityRecheck.onChange(listener)

// Auto-refresh Off on the host that reads the PR makes no automatic re-reads; Checking stays until a manual refresh.
function hostAllowsAutomaticReads(target: GitHubPRMergeabilityReadTarget | null): boolean {
  const runtime = getGitHubSourceRuntimeTarget(target?.sourceContext)
  return (
    getPRAutoRefreshCadenceForHost(
      runtime.kind === 'environment' ? runtime.environmentId : null
    ) !== 'off'
  )
}

let resumeInstalled = false

function installResume(): void {
  if (resumeInstalled || typeof document === 'undefined') {
    return
  }
  resumeInstalled = true
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      githubPRMergeabilityRecheck.resume()
    }
  })
  subscribePRAutoRefreshCadence(() => githubPRMergeabilityRecheck.resume())
}

// A cell clipped by a scrolling list keeps a window-sized rectangle, so the observer's answer counts too.
export function observeSurfaceOnScreen(element: HTMLElement | null, onReveal: () => void) {
  let intersecting = true
  const observer =
    element && typeof IntersectionObserver !== 'undefined'
      ? new IntersectionObserver((entries) => {
          intersecting = entries.at(-1)?.isIntersecting ?? intersecting
          if (intersecting) {
            onReveal()
          }
        })
      : null
  if (element && observer) {
    intersecting = false
    observer.observe(element)
  }
  return {
    isVisible: () => intersecting && isOnScreen(element),
    disconnect: () => observer?.disconnect()
  }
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
    type: 'pr',
    // One light call, within the PR refresh budget and cadence of the host that reads it.
    preview: true,
    budgeted: true
  })
  return item
    ? {
        mergeable: item.mergeable,
        mergeStateStatus: item.mergeStateStatus,
        ...(item.headSha ? { headSha: item.headSha } : {}),
        ...(item.baseRefName ? { baseRefName: item.baseRefName } : {})
      }
    : null
}

/**
 * While GitHub is still computing this PR's mergeability and the surface is on screen, joins the
 * one shared bounded re-read for the PR and returns its answer to overlay on the surface's data.
 */
export function useGitHubPRMergeabilityRecheck(
  item: (GitHubPRMergeStateInput & GitHubPRMergeabilityIdentity) | null,
  target: GitHubPRMergeabilityReadTarget | null,
  elementRef: RefObject<HTMLElement | null>
): GitHubPRMergeabilityFields | null {
  const key =
    item && target?.repoId && isGitHubMergeabilityComputing(item)
      ? target.url.trim().toLowerCase()
      : null
  const headSha = item?.headSha ?? undefined
  const baseSha = item?.baseSha ?? undefined
  const baseRefName = item?.baseRefName ?? undefined
  const resolved = useSyncExternalStore(subscribeRecheck, () =>
    key ? githubPRMergeabilityRecheck.resolved(key, { headSha, baseSha, baseRefName }) : null
  )
  const targetRef = useRef(target)
  useLayoutEffect(() => {
    targetRef.current = target
  })
  useEffect(() => {
    if (!key) {
      return
    }
    installResume()
    // A surface scrolled or switched into view resumes a re-check that found nothing on screen.
    const onScreen = observeSurfaceOnScreen(elementRef.current, () =>
      githubPRMergeabilityRecheck.resume()
    )
    const unsubscribe = githubPRMergeabilityRecheck.subscribe(
      key,
      {
        read: () =>
          targetRef.current ? readMergeability(targetRef.current) : Promise.resolve(null),
        isVisible: onScreen.isVisible,
        canRead: () => hostAllowsAutomaticReads(targetRef.current)
      },
      { headSha, baseSha, baseRefName }
    )
    return () => {
      onScreen.disconnect()
      unsubscribe()
    }
  }, [key, headSha, baseSha, baseRefName, elementRef])
  return resolved
    ? { mergeable: resolved.mergeable, mergeStateStatus: resolved.mergeStateStatus }
    : null
}
