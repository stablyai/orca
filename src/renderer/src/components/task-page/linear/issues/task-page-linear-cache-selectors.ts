import type { LinearCollectionResult } from '../../../../../../shared/linear/workspace-types'
import { LINEAR_ISSUE_LIST_MAX } from '../../../../../../shared/linear/issue-read-limits'
import type { LinearIssue } from '../../../../../../shared/linear/issue-types'
import type { LinearIssueView } from '@/store/slices/linear/linear-issue-read-lifecycle'

export function linearIssueKey(issue: LinearIssue): string {
  return JSON.stringify([issue.workspaceId, issue.id])
}

export function shouldReplaceTaskPageLinearIssuesAfterRefresh(
  currentIssues: readonly LinearIssue[],
  refreshedIssues: readonly LinearIssue[]
): boolean {
  if (currentIssues.length !== refreshedIssues.length) {
    return true
  }
  const currentKeys = new Set(currentIssues.map(linearIssueKey))
  return refreshedIssues.some((issue) => !currentKeys.has(linearIssueKey(issue)))
}

export function reconcileTaskPageLinearIssuesAfterLandingRefresh(
  currentIssues: readonly LinearIssue[],
  refreshedIssues: readonly LinearIssue[]
): LinearIssue[] {
  if (shouldReplaceTaskPageLinearIssuesAfterRefresh(currentIssues, refreshedIssues)) {
    return [...refreshedIssues]
  }
  const refreshedByKey = new Map(refreshedIssues.map((issue) => [linearIssueKey(issue), issue]))
  let changed = false
  const next = currentIssues.map((issue) => {
    const refreshed = refreshedByKey.get(linearIssueKey(issue))
    if (!refreshed || issue === refreshed) {
      return issue
    }
    changed = true
    return refreshed
  })
  return changed ? next : (currentIssues as LinearIssue[])
}

export function taskPageLinearIssuesHaveMore(
  result: LinearIssue[] | LinearCollectionResult<LinearIssue> | null,
  limit: number
): boolean {
  return !Array.isArray(result) && Boolean(result?.hasMore) && limit < LINEAR_ISSUE_LIST_MAX
}

// Why: shorter fallback results keep the current page, while enough returned rows can carry edits.
export function shouldRetainTaskPageLinearIssues(
  retainedCount: number,
  view: {
    kind: LinearIssueView<unknown>['kind']
    data: unknown[] | Pick<LinearCollectionResult<unknown>, 'items' | 'errors'> | null
  }
): boolean {
  if (retainedCount === 0) {
    return false
  }
  const result = view.data
  if (result === null) {
    return true
  }
  const rows = Array.isArray(result) ? result : result.items
  const readSucceeded = view.kind === 'data' && (Array.isArray(result) || !result.errors?.length)
  return !readSucceeded && rows.length < retainedCount
}

/** Returns the page a pending page jump settles on, or null while the list can still grow toward it. */
export function settleTaskPageLinearIssueTargetPage(target: {
  page: number
  loadedPages: number
  canRequestMore: boolean
  hasError: boolean
}): number | null {
  const maxLoadedPage = Math.max(0, target.loadedPages - 1)
  return target.page <= maxLoadedPage || target.hasError || !target.canRequestMore
    ? Math.min(target.page, maxLoadedPage)
    : null
}
