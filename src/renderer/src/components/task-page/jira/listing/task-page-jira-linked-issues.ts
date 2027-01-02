import { isClipboardTextByteLengthOverLimit } from '#shared/clipboard/clipboard-text'
import type { JiraIssue } from '#shared/jira/jira-types'
import { parseJiraIssueUrl } from '#shared/jira/jira-issue-url'
import { foldSearchText } from '#shared/locale-lowercase-index'
import { foldLatinAccents } from '#shared/text/latin-accent-folding'
import type { LinkedJiraIssueRef } from '@/lib/work-items/jira/jira-issue-workspace-attachment'
import type { TaskSourceContext } from '#shared/work-items/task-source-context'
import { readLinkedTaskIssuesWithLimit } from '../../linked-issues/read-linked-task-issues'
import { createTaskPageJiraLoadFailureState } from './task-page-jira-load-state'
import { translate } from '@/i18n/i18n'
import {
  includesComposedSearchText,
  NON_ASCII,
  toSearchWords
} from '#shared/quick-open/quick-open-path-search'

export async function readLinkedJiraIssues(
  refs: readonly LinkedJiraIssueRef[],
  search: (
    jql: string,
    limit: number,
    options: { sourceContext?: TaskSourceContext | null; siteId: string; force: boolean }
  ) => Promise<JiraIssue[]>,
  sourceContext: TaskSourceContext | null | undefined,
  force: boolean
) {
  const results = await readLinkedTaskIssuesWithLimit(refs, async (ref) => {
    try {
      const issues = await search(`key = ${ref.key}`, 1, {
        sourceContext: ref.sourceContext ?? sourceContext,
        siteId: ref.siteId,
        force
      })
      return {
        issue:
          issues.find(
            (issue) =>
              issue.key.toUpperCase() === ref.key && (!issue.siteId || issue.siteId === ref.siteId)
          ) ?? null,
        error: null
      }
    } catch (error) {
      return { issue: null, error: createTaskPageJiraLoadFailureState(error).error }
    }
  })
  return {
    issues: results.flatMap((result) => (result?.issue ? [result.issue] : [])),
    error:
      results.find((result) => result?.error)?.error ??
      (results.some((result) => !result?.issue)
        ? createTaskPageJiraLoadFailureState(
            new Error(
              translate(
                'auto.components.taskPageJiraLinkedIssues.someIssuesFailed',
                'Some Jira issues linked to workspaces could not be loaded. Refresh to try again.'
              )
            )
          ).error
        : null),
    jqlRejection: null
  }
}

function foldIssueLetters(text: string): string {
  // As in the project picker, keep spacing accents and ordinals like Nº literal.
  return NON_ASCII.test(text)
    ? text.replace(/(?:(?=\p{Script=Latin})\p{Cased_Letter}\p{M}*)+/gu, foldLatinAccents)
    : text
}

function issueSearchFields(issue: JiraIssue): string[] {
  return [issue.key, issue.title, issue.project.name, issue.assignee?.displayName ?? '']
}

export function filterLinkedJiraIssues(issues: readonly JiraIssue[], query: string): JiraIssue[] {
  const trimmed = query.trim()
  if (!trimmed) {
    return [...issues]
  }
  const searchWords = toSearchWords(trimmed)
  const link = parseJiraIssueUrl(trimmed)
  const matches = issues.filter((issue) => {
    if (link && issue.key.toUpperCase() === link.issueKey) {
      const own = parseJiraIssueUrl(issue.url)
      if (own?.origin === link.origin && own.sitePath === link.sitePath) {
        return true
      }
    }
    const fields = issueSearchFields(issue).map((value) => foldSearchText(value))
    return searchWords.every((word) =>
      fields.some((field) => includesComposedSearchText(field, word))
    )
  })
  if (matches.length > 0 || link || isClipboardTextByteLengthOverLimit(trimmed, 2 * 1024)) {
    return matches
  }

  const plainWords = toSearchWords(foldIssueLetters(trimmed))
  return issues.filter((issue) => {
    const fields = issueSearchFields(issue).map((value) => foldSearchText(foldIssueLetters(value)))
    return plainWords.every((word) =>
      fields.some((field) => includesComposedSearchText(field, word))
    )
  })
}
