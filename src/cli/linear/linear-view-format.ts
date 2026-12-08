import type { LinearWorkspaceReadError } from '../../shared/linear/agent-result-types'
import type { LinearIssue } from '../../shared/linear/issue-types'
import { appendLinearListTruncation } from '../../shared/linear/list-truncation-format'
import { linearPriorityLabel } from '../../shared/linear/priority-label'
import type {
  LinearCustomViewModel,
  LinearCustomViewSummary,
  LinearProjectSummary
} from '../../shared/linear/project-types'
import type { LinearWorkspaceError } from '../../shared/linear/workspace-types'
import { padEndToTerminalWidth } from '../../shared/terminal/display-width/terminal-display-width'
import { terminalSafeLine as safe } from '../../shared/terminal/output/terminal-safe-text'

export type LinearViewIssueItem = LinearIssue & {
  priorityLabel: string
}

export type LinearViewListResult = {
  views: LinearCustomViewSummary[]
  truncated: boolean
  meta: {
    model: LinearCustomViewModel | 'all'
    limit: number
    returned: number
    hasMore: boolean
    workspaceId?: (string & {}) | 'all'
    partial: boolean
    workspaceErrors: LinearWorkspaceReadError[]
  }
}

export type LinearViewShowResult = {
  view: LinearCustomViewSummary
}

export type LinearViewIssuesResult = {
  viewId: string
  workspaceId: string
  issues: LinearViewIssueItem[]
  truncated: boolean
  meta: {
    limit: number
    returned: number
    hasMore: boolean
    workspaceId: string
    partial: boolean
    workspaceErrors: LinearWorkspaceReadError[]
  }
}

export type LinearViewProjectsResult = {
  viewId: string
  workspaceId: string
  projects: LinearProjectSummary[]
  truncated: boolean
  meta: {
    limit: number
    returned: number
    hasMore: boolean
    workspaceId: string
    partial: boolean
    workspaceErrors: LinearWorkspaceReadError[]
  }
}

function mapWorkspaceErrorCode(
  type: LinearWorkspaceError['type']
): LinearWorkspaceReadError['code'] {
  switch (type) {
    case 'auth':
      return 'linear_auth_expired'
    case 'rate_limited':
      return 'linear_rate_limited'
    case 'network':
      return 'linear_network_error'
    case 'unknown':
      return 'linear_partial'
  }
}

export function normalizeViewWorkspaceErrors(
  errors: LinearWorkspaceError[]
): LinearWorkspaceReadError[] {
  const seen = new Set<string>()
  const unique: LinearWorkspaceReadError[] = []
  for (const error of errors) {
    const key = `${error.workspaceId}:${error.type}:${error.message}`
    if (!seen.has(key)) {
      seen.add(key)
      unique.push({
        workspace: {
          id: error.workspaceId,
          name: error.workspaceName ?? error.workspaceId
        },
        code: mapWorkspaceErrorCode(error.type),
        message: error.message
      })
    }
  }
  return unique
}

export function printLinearViewWarnings(errors: LinearWorkspaceReadError[]): void {
  for (const error of errors) {
    console.error(`warning: ${safe(error.workspace.name)}: ${safe(error.message)}`)
  }
}

export function formatLinearViewList(result: LinearViewListResult): string {
  if (result.views.length === 0) {
    return 'No Linear custom views found.'
  }
  const body = result.views
    .map((view) => {
      const model = padEndToTerminalWidth(safe(view.model), 8)
      const name = padEndToTerminalWidth(safe(view.name), 32)
      const team = view.team?.key ? ` [${safe(view.team.key)}]` : ''
      return `${model} ${name} ${safe(view.id)}${team}`
    })
    .join('\n')
  return appendLinearListTruncation(body, result.views.length, result.truncated)
}

export function formatLinearViewShow(result: LinearViewShowResult): string {
  const view = result.view
  const lines = [`${safe(view.name)} (${safe(view.model)})`, `ID: ${safe(view.id)}`]
  if (view.url) {
    lines.push(`URL: ${safe(view.url)}`)
  }
  if (view.description) {
    lines.push(`Description: ${safe(view.description)}`)
  }
  if (view.team) {
    const teamLabel =
      view.team.key && view.team.name
        ? `${view.team.key} (${view.team.name})`
        : (view.team.key ?? view.team.name ?? view.team.id)
    lines.push(`Team: ${safe(teamLabel)}`)
  }
  if (view.owner?.displayName) {
    lines.push(`Owner: ${safe(view.owner.displayName)}`)
  }
  if (view.shared !== undefined) {
    lines.push(`Shared: ${view.shared ? 'yes' : 'no'}`)
  }
  if (view.workspaceId) {
    const wsLabel = view.workspaceName
      ? `${view.workspaceName} (${view.workspaceId})`
      : view.workspaceId
    lines.push(`Workspace: ${safe(wsLabel)}`)
  }
  return lines.join('\n')
}

export function formatLinearViewIssues(result: LinearViewIssuesResult): string {
  if (result.issues.length === 0) {
    return 'No Linear issues found in custom view.'
  }
  const body = result.issues
    .map((issue) => {
      const state = padEndToTerminalWidth(safe(issue.state?.name ?? ''), 14)
      const assignee = padEndToTerminalWidth(safe(issue.assignee?.displayName ?? 'unassigned'), 16)
      const priority = padEndToTerminalWidth(
        safe(issue.priorityLabel || linearPriorityLabel(issue.priority)),
        8
      )
      return `${padEndToTerminalWidth(safe(issue.identifier), 10)} ${state} ${priority} ${assignee} ${safe(issue.title)}`
    })
    .join('\n')
  return appendLinearListTruncation(body, result.issues.length, result.truncated)
}

export function formatLinearViewProjects(result: LinearViewProjectsResult): string {
  if (result.projects.length === 0) {
    return 'No Linear projects found in custom view.'
  }
  const body = result.projects
    .map((project) => {
      const status = padEndToTerminalWidth(safe(project.status?.name ?? ''), 14)
      const name = padEndToTerminalWidth(safe(project.name), 32)
      return `${name} ${status} ${safe(project.id)}`
    })
    .join('\n')
  return appendLinearListTruncation(body, result.projects.length, result.truncated)
}
