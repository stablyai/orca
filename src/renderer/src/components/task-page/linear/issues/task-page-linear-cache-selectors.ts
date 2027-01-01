import type { LinearCollectionResult } from '../../../../../../shared/linear/workspace-types'
import { LINEAR_ISSUE_LIST_MAX } from '../../../../../../shared/linear/issue-read-limits'
import type { LinearIssue } from '../../../../../../shared/linear/issue-types'
import type { LinearIssueView } from '@/store/slices/linear/linear-issue-read-lifecycle'
import { linearIssueReadError } from '@/lib/work-items/linear/linear-read-error'
import { taskProviderErrorText } from '@/lib/work-items/task-provider-error-copy'

export function linearIssueKey(issue: LinearIssue): string {
  return JSON.stringify([issue.workspaceId, issue.id])
}

function shouldReplaceTaskPageLinearIssuesAfterRefresh(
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
  return updateRetainedTaskPageLinearIssues(currentIssues, refreshedIssues)
}

/** Keeps the current rows and their order, taking the incoming copy of each row both lists have. */
export function updateRetainedTaskPageLinearIssues(
  currentIssues: readonly LinearIssue[],
  incomingIssues: readonly LinearIssue[]
): LinearIssue[] {
  const incomingByKey = new Map(incomingIssues.map((issue) => [linearIssueKey(issue), issue]))
  let changed = false
  const next = currentIssues.map((issue) => {
    const incoming = incomingByKey.get(linearIssueKey(issue))
    if (!incoming || issue === incoming) {
      return issue
    }
    changed = true
    return incoming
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
  // A refused workspace stays refused, so its missing rows are the answer, not a failed read.
  const readSucceeded =
    view.kind === 'data' &&
    (Array.isArray(result) || !result.errors?.some((error) => error.type !== 'auth'))
  return !readSucceeded && rows.length < retainedCount
}

/** A settled read's error; partial when an 'all' read still has the other workspaces' rows. */
export function taskPageLinearReadError(
  view: LinearIssueView<LinearIssue[] | LinearCollectionResult<LinearIssue>>,
  workspaceId: string | null
): { error?: string | null; partial?: boolean } {
  if (view.kind === 'error') {
    return { error: taskProviderErrorText(linearIssueReadError(view.error)), partial: false }
  }
  if (view.kind !== 'data') {
    return {}
  }
  const failed = view.data && !Array.isArray(view.data) ? view.data.errors?.[0] : undefined
  return {
    error: failed ? taskProviderErrorText(linearIssueReadError(failed.message)) : null,
    partial: failed !== undefined && workspaceId === 'all'
  }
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
