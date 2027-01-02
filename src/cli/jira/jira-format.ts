import { jiraPromptMarkdown } from '#shared/jira/jira-table-code'
import type {
  JiraComment,
  JiraCreateIssueResult,
  JiraIssue,
  JiraPriority,
  JiraProject,
  JiraIssueType,
  JiraTransition,
  JiraUser
} from '#shared/jira/jira-types'

function issueHeadline(issue: JiraIssue): string {
  return `${issue.key} ${issue.title}`
}

export function formatJiraIssue(issue: JiraIssue): string {
  const lines = [
    issueHeadline(issue),
    `URL: ${issue.url}`,
    `Status: ${issue.status.name} (${issue.status.categoryName})`,
    `Type: ${issue.issueType.name}`,
    `Project: ${issue.project.key} ${issue.project.name}`,
    `Assignee: ${issue.assignee?.displayName ?? 'unassigned'}`,
    `Reporter: ${issue.reporter?.displayName ?? 'unknown'}`,
    `Priority: ${issue.priority?.name ?? 'none'}`
  ]
  if (issue.labels.length > 0) {
    lines.push(`Labels: ${issue.labels.join(', ')}`)
  }
  if (issue.siteName) {
    lines.push(`Site: ${issue.siteName}`)
  }
  lines.push(`Updated: ${issue.updatedAt}`)
  if (issue.description) {
    lines.push('', jiraPromptMarkdown(issue.description))
  }
  return lines.join('\n')
}

// The host's own caps: its answer is a bare list, so a full one is the only sign that it was cut.
const DEFAULT_ISSUE_LIMIT = 30
const MAX_ISSUE_LIMIT = 100
const MAX_ASSIGNABLE_USERS = 50

export function formatJiraIssueList(issues: JiraIssue[], limit = DEFAULT_ISSUE_LIMIT): string {
  if (issues.length === 0) {
    return 'No issues.'
  }
  const lines = issues.map(
    (issue) =>
      `${issue.key}\t${issue.status.name}\t${issue.assignee?.displayName ?? 'unassigned'}\t${issue.title}`
  )
  if (issues.length >= MAX_ISSUE_LIMIT) {
    lines.push(
      `showing ${issues.length}, the most per call; more may match. Narrow it with orca jira search <jql>.`
    )
  } else if (issues.length >= limit) {
    lines.push(
      `showing ${issues.length}; more may match. Pass --limit <n> (max ${MAX_ISSUE_LIMIT}).`
    )
  }
  return lines.join('\n')
}

export function formatJiraProjectList(projects: JiraProject[]): string {
  if (projects.length === 0) {
    return 'No projects.'
  }
  return projects.map((project) => `${project.key}\t${project.id}\t${project.name}`).join('\n')
}

export function formatJiraIssueTypeList(issueTypes: JiraIssueType[]): string {
  if (issueTypes.length === 0) {
    return 'No issue types.'
  }
  return issueTypes
    .map((type) => `${type.id}\t${type.name}${type.subtask ? '\t(subtask)' : ''}`)
    .join('\n')
}

export function formatJiraTransitionList(transitions: JiraTransition[]): string {
  if (transitions.length === 0) {
    return 'No available transitions.'
  }
  return transitions
    .map((transition) => `${transition.id}\t${transition.name}\t→ ${transition.to.name}`)
    .join('\n')
}

export function formatJiraPriorityList(priorities: JiraPriority[]): string {
  if (priorities.length === 0) {
    return 'No priorities.'
  }
  return priorities.map((priority) => `${priority.id}\t${priority.name}`).join('\n')
}

export function formatJiraUserList(users: JiraUser[]): string {
  if (users.length === 0) {
    return 'No assignable users.'
  }
  const lines = users.map((user) => `${user.accountId}\t${user.displayName}`)
  if (users.length >= MAX_ASSIGNABLE_USERS) {
    lines.push(
      `showing ${users.length}, the most per call; more may match. Narrow it with --query <text>.`
    )
  }
  return lines.join('\n')
}

export function formatJiraCommentList(comments: JiraComment[]): string {
  if (comments.length === 0) {
    return 'No comments.'
  }
  return comments
    .map((comment) =>
      [
        `${comment.user?.displayName ?? 'unknown'} — ${comment.createdAt}`,
        jiraPromptMarkdown(comment.body)
      ].join('\n')
    )
    .join('\n\n')
}

export function formatJiraCreate(result: Extract<JiraCreateIssueResult, { ok: true }>): string {
  return [`Created ${result.key}`, `URL: ${result.url}`].join('\n')
}
