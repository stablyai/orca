import type { GitHubWorkItem } from '../../../../../../shared/github/work-items/work-item-types'
import type {
  GitHubIssueCloseReason,
  GitHubIssueUpdate
} from '../../../../../../shared/work-items/issue-mutation-types'
import {
  includesComposedSearchText,
  toComposedSearchQuery
} from '../../../../../../shared/quick-open/quick-open-path-search'
import { foldSearchText } from '#shared/locale-lowercase-index'

export type TaskPageGitHubCloseAction =
  | { stateReason: Exclude<GitHubIssueCloseReason, 'duplicate'> }
  | { stateReason: 'duplicate'; duplicateOf: number }

export type TaskPageGitHubDuplicateValidation =
  | { ok: true; duplicateOf: number }
  | {
      ok: false
      reason: 'missing' | 'not_integer' | 'not_positive' | 'same_issue'
    }

export type TaskPageGitHubDuplicateValidationError = Extract<
  TaskPageGitHubDuplicateValidation,
  { ok: false }
>

type TranslateDuplicateError = (key: string, fallback: string) => string

/** Issues are written as `#123`, so a pasted or typed reference drops its leading hash. */
function withoutIssueHash(value: string): string {
  return value.trim().replace(/^#/, '')
}

export function buildTaskPageGitHubCloseUpdate(
  action: TaskPageGitHubCloseAction
): GitHubIssueUpdate {
  return {
    state: 'closed',
    stateReason: action.stateReason,
    ...(action.stateReason === 'duplicate' ? { duplicateOf: action.duplicateOf } : {})
  }
}

export function validateTaskPageGitHubDuplicateTarget(
  value: string,
  currentIssueNumber: number
): TaskPageGitHubDuplicateValidation {
  const trimmed = withoutIssueHash(value)
  if (!trimmed) {
    return { ok: false, reason: 'missing' }
  }
  if (!/^\d+$/.test(trimmed)) {
    return { ok: false, reason: 'not_integer' }
  }
  const duplicateOf = Number(trimmed)
  if (!Number.isSafeInteger(duplicateOf) || duplicateOf <= 0) {
    return { ok: false, reason: 'not_positive' }
  }
  if (duplicateOf === currentIssueNumber) {
    return { ok: false, reason: 'same_issue' }
  }
  return { ok: true, duplicateOf }
}

export function getTaskPageGitHubDuplicateTargetErrorMessage(
  validation: TaskPageGitHubDuplicateValidationError,
  translate: TranslateDuplicateError
): string {
  switch (validation.reason) {
    case 'missing':
      return translate(
        'auto.components.TaskPage.duplicateIssueMissing',
        'Enter an issue number in this repository.'
      )
    case 'not_integer':
      return translate(
        'auto.components.TaskPage.duplicateIssueNotInteger',
        'Use a whole issue number.'
      )
    case 'not_positive':
      return translate(
        'auto.components.TaskPage.duplicateIssueNotPositive',
        'Use a positive issue number.'
      )
    case 'same_issue':
      return translate(
        'auto.components.TaskPage.duplicateIssueSameIssue',
        'Choose a different issue.'
      )
  }
}

export function getTaskPageGitHubDuplicateCandidates(
  items: readonly GitHubWorkItem[],
  currentIssueNumber: number,
  query: string
): GitHubWorkItem[] {
  const trimmed = withoutIssueHash(query)
  const searchQuery = trimmed ? toComposedSearchQuery(foldSearchText(trimmed)) : null
  return items.filter((candidate) => {
    if (candidate.type !== 'issue' || candidate.number === currentIssueNumber) {
      return false
    }
    if (!searchQuery) {
      return true
    }
    return (
      includesComposedSearchText(foldSearchText(candidate.title), searchQuery) ||
      String(candidate.number).includes(searchQuery.lower)
    )
  })
}
